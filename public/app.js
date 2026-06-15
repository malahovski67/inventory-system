// ממשק המשתמש - מתקשר עם ה-API של השרת.
const $ = (sel) => document.querySelector(sel);
const api = async (path, options = {}) => {
  const res = await fetch('/api' + path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  if (res.status === 401) {
    showAuth();
    throw new Error('יש להתחבר מחדש');
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 403 && data.expired) {
    showAuthExpired(data.error);
    throw new Error(data.error);
  }
  if (!res.ok) throw new Error(data.error || 'שגיאה בשרת');
  return data;
};

const nis = (n) => '₪' + Number(n).toLocaleString('he-IL', { maximumFractionDigits: 2 });

// קישור לפתיחת שיחת וואטסאפ. ממיר מספר ישראלי (0...) לפורמט בינלאומי (972...)
function waLink(phone) {
  let digits = String(phone).replace(/\D/g, '');
  if (digits.startsWith('0')) digits = '972' + digits.slice(1);
  return 'https://wa.me/' + digits;
}
const fmtDate = (iso) => new Date(iso).toLocaleString('he-IL', { dateStyle: 'short', timeStyle: 'short' });

let products = [];
let categories = [];
let currentImage = ''; // תמונת המוצר שנערך כעת (data URL)
let currentLocationImage = ''; // תמונת המיקום של המוצר שנערך כעת (data URL)

// מידות חולצות זמינות
const SIZES = ['2', '4', '6', '8', '10', '12', '14', '16', '18', 'S', 'M', 'L', 'XL', 'XXL', '3XL', '4XL'];

// מזהי מוצרים שפירוט המידות שלהם פתוח כעת
const expandedSizes = new Set();

// רוחבי גליל לפלוטר זמינים (ס"מ)
const ROLL_WIDTHS = [62, 92, 105, 127, 158];
let materials = [];

// קריאת קובץ תמונה, הקטנה ודחיסה ל-data URL קטן
function fileToResizedDataUrl(file, maxSize = 400, quality = 0.8, type = 'image/jpeg') {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        let { width, height } = img;
        if (width > height && width > maxSize) {
          height = Math.round((height * maxSize) / width);
          width = maxSize;
        } else if (height > maxSize) {
          width = Math.round((width * maxSize) / height);
          height = maxSize;
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        canvas.getContext('2d').drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL(type, quality));
      };
      img.onerror = reject;
      img.src = reader.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

// ---------- צליל קליק ----------
let audioCtx = null;
function playClick() {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const t = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(600, t);
    osc.frequency.exponentialRampToValueAtTime(300, t + 0.04);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.08, t + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
    osc.connect(gain).connect(audioCtx.destination);
    osc.start(t);
    osc.stop(t + 0.06);
  } catch {
    /* שמע לא נתמך — מתעלמים */
  }
}
// צליל בכל לחיצה (שלב הלכידה, כך שיופעל לפני שאר המטפלים)
document.addEventListener('click', playClick, true);

function toast(msg, type = '') {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast ' + type;
  setTimeout(() => t.classList.add('hidden'), 2600);
}

// ---------- ניווט בין לשוניות ----------
document.querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
    document.querySelectorAll('.panel').forEach((p) => p.classList.remove('active'));
    tab.classList.add('active');
    $('#' + tab.dataset.tab).classList.add('active');
    if (tab.dataset.tab === 'dashboard') loadDashboard();
    if (tab.dataset.tab === 'materials') loadMaterials();
    if (tab.dataset.tab === 'jobs') loadJobs();
  });
});

// ---------- סקירה ----------
async function loadDashboard() {
  const s = await api('/stats');
  $('#stat-products').textContent = s.totalProducts;
  $('#stat-units').textContent = s.totalUnits.toLocaleString('he-IL');
  $('#stat-value').textContent = nis(s.totalValue);
  $('#stat-low').textContent = s.lowStockCount;

  const list = $('#low-stock-list');
  if (!s.lowStock.length) {
    list.innerHTML = '<div class="empty">אין מוצרים במלאי נמוך 👍</div>';
    return;
  }
  list.innerHTML = s.lowStock
    .map(
      (p) => `<div class="alert-item">
        <span><strong>${esc(p.name)}</strong> ${p.sku ? '· ' + esc(p.sku) : ''}</span>
        <span class="qty">${p.quantity} / סף ${p.minStock}</span>
      </div>`
    )
    .join('');
}

// ---------- מוצרים ----------
async function loadProducts() {
  products = await api('/products');
  renderProducts();
}

function renderProducts() {
  const term = $('#product-search').value.trim().toLowerCase();
  const cat = $('#category-filter').value;
  const rows = products.filter((p) => {
    const matchTerm =
      !term ||
      p.name.toLowerCase().includes(term) ||
      (p.location || '').toLowerCase().includes(term) ||
      p.category.toLowerCase().includes(term);
    const matchCat = !cat || p.category === cat;
    return matchTerm && matchCat;
  });
  const body = $('#products-body');
  if (!rows.length) {
    body.innerHTML = `<tr><td colspan="9" class="empty" style="border:none">לא נמצאו מוצרים</td></tr>`;
    return;
  }
  // חיצי הסדר זמינים רק כשאין סינון/חיפוש פעיל (הסדר גלובלי)
  const filtering = !!(term || cat);
  body.innerHTML = rows
    .map((p) => {
      const low = p.quantity <= p.minStock;
      const open = expandedSizes.has(p.id);
      const idx = products.indexOf(p);
      const orderCell = `<div class="order-cell">
        <button class="ord-btn" onclick="moveProduct(${p.id},'up')" ${filtering || idx === 0 ? 'disabled' : ''} title="הזז למעלה">▲</button>
        <button class="ord-btn" onclick="moveProduct(${p.id},'down')" ${filtering || idx === products.length - 1 ? 'disabled' : ''} title="הזז למטה">▼</button>
      </div>`;
      // למוצר עם מידות: סך כולל + כפתור "מידות" שפותח שורת פירוט. אחרת — סטפר ±1.
      const qtyCell = p.hasSizes
        ? `<div class="qty-sizes">
             <span class="qnum">${p.quantity}${low ? ' ⚠️' : ''}</span>
             <button class="btn icon ${open ? 'primary' : ''}" onclick="toggleSizes(${p.id})">
               ${open ? '▲ הסתר' : '▾ מידות'}
             </button>
           </div>`
        : `<div class="stepper">
             <button class="step" onclick="adjustQty(${p.id},'out')" ${p.quantity <= 0 ? 'disabled' : ''} title="הורדה ב-1">−</button>
             <span class="qnum">${p.quantity}${low ? ' ⚠️' : ''}</span>
             <button class="step" onclick="adjustQty(${p.id},'in')" title="הוספה ב-1">+</button>
           </div>`;

      const mainRow = `<tr class="${low ? 'low' : ''}">
        <td>${orderCell}</td>
        <td>${p.image ? `<img class="thumb" src="${p.image}" alt="${esc(p.name)}" />` : '<span class="no-img">📦</span>'}</td>
        <td><strong>${esc(p.name)}</strong></td>
        <td>${p.location || p.locationImage ? `<button class="btn icon" onclick="showLocation(${p.id})">מיקום</button>` : '<span class="muted">—</span>'}</td>
        <td>${esc(p.category) || '—'}</td>
        <td class="${p.quantity === 0 ? 'out-of-stock' : ''}">${qtyCell}</td>
        <td>${nis(p.price)}</td>
        <td>${nis(p.quantity * p.price)}</td>
        <td class="actions-cell">
          <button class="btn icon" onclick="openSuppliers(${p.id})">ספק${p.suppliers?.length ? ` (${p.suppliers.length})` : ''}</button>
          <button class="btn icon" onclick="editProduct(${p.id})">עריכה</button>
          <button class="btn icon danger" onclick="removeProduct(${p.id})">מחיקה</button>
        </td>
      </tr>`;

      const detailRow = p.hasSizes && open ? sizesDetailRow(p) : '';
      return mainRow + detailRow;
    })
    .join('');
}

// שורת פירוט נפתחת עם כל הנתונים והמידות של המוצר
function sizesDetailRow(p) {
  const chips = p.sizes.length
    ? p.sizes
        .map((s) => `<div class="size-chip"><span class="sc-size">מידה ${esc(s.size)}</span><span class="sc-qty">${s.quantity}</span></div>`)
        .join('')
    : '<span class="muted">אין מלאי במידות כלשהן</span>';
  return `<tr class="sizes-detail-row">
    <td colspan="9">
      <div class="sizes-detail">
        <div class="sizes-detail-head">
          <strong>${esc(p.name)}</strong> — פירוט מידות
        </div>
        <div class="sizes-detail-meta">
          <span>מיקום: ${esc(p.location) || '—'}</span>
          <span>קטגוריה: ${esc(p.category) || '—'}</span>
          <span>מחיר ליח': ${nis(p.price)}</span>
          <span>סה"כ במלאי: <strong>${p.quantity}</strong> יח'</span>
          <span>שווי כולל: <strong>${nis(p.quantity * p.price)}</strong></span>
        </div>
        <div class="size-chips">${chips}</div>
      </div>
    </td>
  </tr>`;
}

window.toggleSizes = (id) => {
  if (expandedSizes.has(id)) expandedSizes.delete(id);
  else expandedSizes.add(id);
  renderProducts();
};

$('#product-search').addEventListener('input', renderProducts);
$('#category-filter').addEventListener('change', renderProducts);

// תצוגת זום בריחוף על תמונה ממוזערת בטבלה
const imgZoom = document.createElement('div');
imgZoom.className = 'img-zoom hidden';
imgZoom.innerHTML = '<img alt="" />';
document.body.appendChild(imgZoom);

function positionZoom(x, y) {
  const size = 250; // קירוב לגודל המרבי של תיבת הזום
  let left = x + 18;
  let top = y + 18;
  if (left + size > window.innerWidth) left = x - size - 18;
  if (top + size > window.innerHeight) top = window.innerHeight - size - 12;
  if (top < 8) top = 8;
  imgZoom.style.left = left + 'px';
  imgZoom.style.top = top + 'px';
}

const productsBody = $('#products-body');
productsBody.addEventListener('mouseover', (e) => {
  const thumb = e.target.closest('.thumb');
  if (!thumb) return;
  imgZoom.querySelector('img').src = thumb.src;
  positionZoom(e.clientX, e.clientY);
  imgZoom.classList.remove('hidden');
});
productsBody.addEventListener('mousemove', (e) => {
  if (!imgZoom.classList.contains('hidden')) positionZoom(e.clientX, e.clientY);
});
productsBody.addEventListener('mouseout', (e) => {
  if (e.target.closest('.thumb')) imgZoom.classList.add('hidden');
});

// קטגוריות
async function loadCategories() {
  categories = await api('/categories');
  fillCategoryFilter();
}

// רשימת הסינון בטאב המוצרים (שומרת על הבחירה הנוכחית)
function fillCategoryFilter() {
  const sel = $('#category-filter');
  const current = sel.value;
  sel.innerHTML = ['<option value="">כל הקטגוריות</option>']
    .concat(categories.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`))
    .join('');
  sel.value = categories.includes(current) ? current : '';
}

// יצירת קטגוריה חדשה בחלון מעוצב (משותף לכפתור בסרגל ולכפתור בחלון העריכה).
// מחזיר Promise שנפתר עם שם הקטגוריה שנוצרה, או null אם בוטל.
let categoryResolve = null;

function promptNewCategory() {
  return new Promise((resolve) => {
    categoryResolve = resolve;
    $('#cat-name').value = '';
    $('#category-modal').classList.remove('hidden');
    $('#cat-name').focus();
  });
}

function closeCategoryModal(result) {
  $('#category-modal').classList.add('hidden');
  if (categoryResolve) {
    categoryResolve(result ?? null);
    categoryResolve = null;
  }
}

$('#cat-cancel').addEventListener('click', () => closeCategoryModal(null));
$('#category-modal').addEventListener('click', (e) => {
  if (e.target.id === 'category-modal') closeCategoryModal(null);
});
$('#cat-name').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); $('#cat-save').click(); }
  if (e.key === 'Escape') closeCategoryModal(null);
});

$('#cat-save').addEventListener('click', async () => {
  const name = $('#cat-name').value.trim();
  if (!name) return toast('יש להזין שם קטגוריה', 'error');
  try {
    const created = await api('/categories', { method: 'POST', body: JSON.stringify({ name }) });
    await loadCategories();
    toast('הקטגוריה נוספה', 'success');
    closeCategoryModal(created.name);
  } catch (e) {
    toast(e.message, 'error');
  }
});

$('#add-category-btn').addEventListener('click', () => promptNewCategory());

function fillCategorySelect(selected = '') {
  const opts = ['<option value="">— ללא קטגוריה —</option>'].concat(
    categories.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`)
  );
  // אם למוצר קטגוריה שאינה ברשימה (נתון ישן) — הצג אותה גם כן
  if (selected && !categories.includes(selected)) {
    opts.push(`<option value="${esc(selected)}">${esc(selected)}</option>`);
  }
  $('#p-category').innerHTML = opts.join('');
  $('#p-category').value = selected;
}

$('#add-cat-btn').addEventListener('click', async () => {
  const name = await promptNewCategory();
  if (name) fillCategorySelect(name);
});

// חלון מודאלי
function openModal(product = null) {
  $('#modal-title').textContent = product ? 'עריכת מוצר' : 'מוצר חדש';
  $('#p-id').value = product?.id || '';
  $('#p-name').value = product?.name || '';
  $('#p-location').value = product?.location || '';
  fillCategorySelect(product?.category || '');
  $('#p-quantity').value = product?.quantity ?? 0;
  $('#p-minStock').value = product?.minStock ?? 0;
  $('#p-price').value = product?.price ?? 0;
  currentImage = product?.image || '';
  $('#p-image-file').value = '';
  renderImagePreview();
  currentLocationImage = product?.locationImage || '';
  $('#p-location-image-file').value = '';
  renderLocationImagePreview();
  $('#p-hasSizes').checked = !!product?.hasSizes;
  buildSizesGrid(product?.sizes || []);
  toggleSizesUI();
  $('#product-modal').classList.remove('hidden');
  $('#p-name').focus();
}

// בונה את רשת המידות עם שדה כמות לכל מידה, וממלא ערכים קיימים
function buildSizesGrid(sizes) {
  const map = {};
  for (const s of sizes) map[s.size] = s.quantity;
  $('#sizes-grid').innerHTML = SIZES.map(
    (sz) => `<label class="size-cell">${sz}
      <input type="number" min="0" data-size="${sz}" value="${map[sz] || 0}" />
    </label>`
  ).join('');
}

// מציג רשת מידות או שדה כמות רגיל לפי מצב התיבה
function toggleSizesUI() {
  const on = $('#p-hasSizes').checked;
  $('#qty-field').style.display = on ? 'none' : '';
  $('#sizes-grid').style.display = on ? 'grid' : 'none';
}

$('#p-hasSizes').addEventListener('change', toggleSizesUI);

function renderImagePreview() {
  const row = $('#img-preview-row');
  if (currentImage) {
    $('#p-image-preview').src = currentImage;
    row.style.display = 'flex';
  } else {
    row.style.display = 'none';
  }
}

$('#p-image-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    currentImage = await fileToResizedDataUrl(file);
    renderImagePreview();
  } catch {
    toast('שגיאה בטעינת התמונה', 'error');
  }
});

$('#remove-image-btn').addEventListener('click', () => {
  currentImage = '';
  $('#p-image-file').value = '';
  renderImagePreview();
});

function renderLocationImagePreview() {
  const row = $('#location-img-preview-row');
  if (currentLocationImage) {
    $('#p-location-image-preview').src = currentLocationImage;
    row.style.display = 'flex';
  } else {
    row.style.display = 'none';
  }
}

$('#p-location-image-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    currentLocationImage = await fileToResizedDataUrl(file);
    renderLocationImagePreview();
  } catch {
    toast('שגיאה בטעינת התמונה', 'error');
  }
});

$('#remove-location-image-btn').addEventListener('click', () => {
  currentLocationImage = '';
  $('#p-location-image-file').value = '';
  renderLocationImagePreview();
});
function closeModal() { $('#product-modal').classList.add('hidden'); }

$('#add-product-btn').addEventListener('click', () => openModal());
$('#modal-cancel').addEventListener('click', closeModal);
$('#product-modal').addEventListener('click', (e) => { if (e.target.id === 'product-modal') closeModal(); });

window.editProduct = (id) => openModal(products.find((p) => p.id === id));

// הזזת מוצר בסדר התצוגה (חיצים)
window.moveProduct = async (id, direction) => {
  try {
    await api(`/products/${id}/move`, { method: 'POST', body: JSON.stringify({ direction }) });
    await loadProducts();
  } catch (e) {
    toast(e.message, 'error');
  }
};

// עדכון מהיר של כמות ישירות מהטבלה (נרשם כתנועת מלאי)
window.adjustQty = async (id, type) => {
  try {
    await api('/movements', {
      method: 'POST',
      body: JSON.stringify({ productId: id, type, quantity: 1, note: 'עדכון מהיר מהטבלה' }),
    });
    await loadProducts();
  } catch (e) {
    toast(e.message, 'error');
  }
};

$('#modal-save').addEventListener('click', async () => {
  const id = $('#p-id').value;
  const hasSizes = $('#p-hasSizes').checked;
  const payload = {
    name: $('#p-name').value,
    location: $('#p-location').value,
    locationImage: currentLocationImage,
    category: $('#p-category').value,
    minStock: Number($('#p-minStock').value),
    price: Number($('#p-price').value),
    image: currentImage,
    hasSizes,
  };
  if (hasSizes) {
    payload.sizes = [...$('#sizes-grid').querySelectorAll('input')].map((inp) => ({
      size: inp.dataset.size,
      quantity: Number(inp.value) || 0,
    }));
  } else {
    payload.quantity = Number($('#p-quantity').value);
  }
  if (!payload.name.trim()) return toast('יש להזין שם מוצר', 'error');
  try {
    if (id) {
      await api('/products/' + id, { method: 'PUT', body: JSON.stringify(payload) });
      toast('המוצר עודכן', 'success');
    } else {
      await api('/products', { method: 'POST', body: JSON.stringify(payload) });
      toast('המוצר נוסף', 'success');
    }
    closeModal();
    await loadProducts();
  } catch (e) {
    toast(e.message, 'error');
  }
});

window.removeProduct = async (id) => {
  const p = products.find((x) => x.id === id);
  if (!confirm(`למחוק את "${p?.name}"? פעולה זו אינה הפיכה.`)) return;
  try {
    await api('/products/' + id, { method: 'DELETE' });
    toast('המוצר נמחק', 'success');
    await loadProducts();
  } catch (e) {
    toast(e.message, 'error');
  }
};

// ---------- מיקום ----------
window.showLocation = (id) => {
  const p = products.find((x) => x.id === id);
  if (!p) return;
  $('#location-modal-title').textContent = 'מיקום — ' + p.name;
  const txt = $('#location-text');
  txt.textContent = p.location || (p.locationImage ? '' : 'לא הוגדר מיקום');
  txt.style.display = txt.textContent ? 'block' : 'none';
  const img = $('#location-image');
  if (p.locationImage) {
    img.src = p.locationImage;
    img.style.display = 'block';
  } else {
    img.style.display = 'none';
  }
  $('#location-modal').classList.remove('hidden');
};
$('#location-close').addEventListener('click', () => $('#location-modal').classList.add('hidden'));
$('#location-modal').addEventListener('click', (e) => {
  if (e.target.id === 'location-modal') $('#location-modal').classList.add('hidden');
});

// ---------- ספקים (משותף למוצרים ולחומרי גלם) ----------
let supplierTarget = null; // { type: 'product' | 'material', id }

// הישות הנוכחית שעליה עובדים בחלון הספקים
function currentSupplierEntity() {
  if (!supplierTarget) return null;
  const arr = supplierTarget.type === 'material' ? materials : products;
  return arr.find((x) => x.id === supplierTarget.id) || null;
}

window.openSuppliers = (id) => openSupplierModalFor('product', id);
window.openMaterialSuppliers = (id) => openSupplierModalFor('material', id);

function openSupplierModalFor(type, id) {
  const arr = type === 'material' ? materials : products;
  const ent = arr.find((x) => x.id === id);
  if (!ent) return;
  supplierTarget = { type, id };
  const label = ent.name || `${ent.kind} ${ent.width} ס"מ`;
  $('#supplier-modal-title').textContent = 'ספקים — ' + label;
  fillSupplierSelect();
  renderSupplierList();
  $('#supplier-modal').classList.remove('hidden');
}

function renderSupplierList() {
  const ent = currentSupplierEntity();
  const sups = ent?.suppliers || [];
  const list = $('#supplier-list');
  if (!sups.length) {
    list.innerHTML = '<div class="empty">לא הוגדרו ספקים עדיין</div>';
    return;
  }
  list.innerHTML = sups
    .map(
      (s, i) => `<div class="supplier-item">
        <div class="sup-info">
          <strong>${esc(s.name)}</strong>
          ${s.phone ? `<a href="${waLink(s.phone)}" target="_blank" rel="noopener" class="sup-phone" title="פתח שיחה בוואטסאפ">💬 ${esc(s.phone)}</a>` : '<span class="muted">ללא טלפון</span>'}
        </div>
        <button class="btn icon danger" onclick="removeSupplier(${i})">הסר</button>
      </div>`
    )
    .join('');
}

// שומר את רשימת הספקים של הישות הנוכחית (מוצר/חומר גלם) ומסנכרן את הטבלה
async function saveSuppliers(suppliers) {
  const base = supplierTarget.type === 'material' ? '/materials/' : '/products/';
  const updated = await api(base + supplierTarget.id, { method: 'PUT', body: JSON.stringify({ suppliers }) });
  const arr = supplierTarget.type === 'material' ? materials : products;
  const idx = arr.findIndex((x) => x.id === supplierTarget.id);
  if (idx !== -1) arr[idx] = updated;
  renderSupplierList();
  if (supplierTarget.type === 'material') renderMaterials();
  else renderProducts();
}

// מילוי הרשימה הנפתחת מתוך מאגר הספקים הגלובלי
function fillSupplierSelect() {
  const sel = $('#sup-select');
  if (!supplierRegistry.length) {
    sel.innerHTML = '<option value="">— אין ספקים במאגר —</option>';
    return;
  }
  sel.innerHTML = supplierRegistry
    .map((s) => `<option value="${s.id}">${esc(s.name)}${s.phone ? ' — ' + esc(s.phone) : ''}</option>`)
    .join('');
}

// הוספת ספק נבחר מהמאגר אל הישות הנוכחית
$('#sup-add-btn').addEventListener('click', async () => {
  if (!supplierRegistry.length) return toast('צור ספקים במאגר תחילה', 'error');
  const chosen = supplierRegistry.find((s) => String(s.id) === $('#sup-select').value);
  if (!chosen) return toast('יש לבחור ספק', 'error');
  const ent = currentSupplierEntity();
  if ((ent.suppliers || []).some((s) => s.name === chosen.name)) {
    return toast('הספק כבר נמצא ברשימה', 'error');
  }
  try {
    await saveSuppliers([...(ent.suppliers || []), { name: chosen.name, phone: chosen.phone }]);
    const list = $('#supplier-list');
    list.scrollTo({ top: list.scrollHeight, behavior: 'smooth' });
    toast('הספק נוסף', 'success');
  } catch (e) {
    toast(e.message, 'error');
  }
});

window.removeSupplier = async (index) => {
  const ent = currentSupplierEntity();
  try {
    await saveSuppliers((ent.suppliers || []).filter((_, i) => i !== index));
    toast('הספק הוסר', 'success');
  } catch (e) {
    toast(e.message, 'error');
  }
};

$('#supplier-close').addEventListener('click', () => $('#supplier-modal').classList.add('hidden'));
$('#supplier-modal').addEventListener('click', (e) => {
  if (e.target.id === 'supplier-modal') $('#supplier-modal').classList.add('hidden');
});
$('#manage-suppliers-link').addEventListener('click', openSuppliersMgmt);

// ---------- מאגר ספקים גלובלי ----------
let supplierRegistry = [];

async function loadSuppliers() {
  supplierRegistry = await api('/suppliers');
  fillSupplierSelect();
  renderSuppliersMgmtList();
}

function openSuppliersMgmt() {
  $('#mgmt-sup-name').value = '';
  $('#mgmt-sup-phone').value = '';
  renderSuppliersMgmtList();
  $('#suppliers-mgmt-modal').classList.remove('hidden');
  $('#mgmt-sup-name').focus();
}

function renderSuppliersMgmtList() {
  const list = $('#suppliers-mgmt-list');
  if (!supplierRegistry.length) {
    list.innerHTML = '<div class="empty">המאגר ריק — הוסף ספקים</div>';
    return;
  }
  list.innerHTML = supplierRegistry
    .map(
      (s) => `<div class="supplier-item">
        <div class="sup-info">
          <strong>${esc(s.name)}</strong>
          ${s.phone ? `<a href="${waLink(s.phone)}" target="_blank" rel="noopener" class="sup-phone" title="פתח שיחה בוואטסאפ">💬 ${esc(s.phone)}</a>` : '<span class="muted">ללא טלפון</span>'}
        </div>
        <button class="btn icon danger" onclick="removeGlobalSupplier(${s.id})">מחיקה</button>
      </div>`
    )
    .join('');
}

$('#mgmt-sup-add-btn').addEventListener('click', async () => {
  const name = $('#mgmt-sup-name').value.trim();
  const phone = $('#mgmt-sup-phone').value.trim();
  if (!name) return toast('יש להזין שם ספק', 'error');
  try {
    await api('/suppliers', { method: 'POST', body: JSON.stringify({ name, phone }) });
    await loadSuppliers();
    $('#mgmt-sup-name').value = '';
    $('#mgmt-sup-phone').value = '';
    $('#mgmt-sup-name').focus();
    const list = $('#suppliers-mgmt-list');
    list.scrollTo({ top: list.scrollHeight, behavior: 'smooth' });
    toast('הספק נוסף למאגר', 'success');
  } catch (e) {
    toast(e.message, 'error');
  }
});

window.removeGlobalSupplier = async (id) => {
  try {
    await api('/suppliers/' + id, { method: 'DELETE' });
    await loadSuppliers();
    toast('הספק הוסר מהמאגר', 'success');
  } catch (e) {
    toast(e.message, 'error');
  }
};

$('#mgmt-sup-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#mgmt-sup-phone').focus(); });
$('#mgmt-sup-phone').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#mgmt-sup-add-btn').click(); });
$('#add-supplier-btn').addEventListener('click', openSuppliersMgmt);
$('#suppliers-mgmt-close').addEventListener('click', () => $('#suppliers-mgmt-modal').classList.add('hidden'));
$('#suppliers-mgmt-modal').addEventListener('click', (e) => {
  if (e.target.id === 'suppliers-mgmt-modal') $('#suppliers-mgmt-modal').classList.add('hidden');
});

// בריחה מתווי HTML למניעת XSS
function esc(str) {
  return String(str).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])
  );
}

// ---------- חומרי גלם ----------
async function loadMaterials() {
  materials = await api('/materials');
  renderMaterials();
}

function renderMaterials() {
  const body = $('#materials-body');
  if (!materials.length) {
    body.innerHTML = `<tr><td colspan="5" class="empty" style="border:none">אין חומרי גלם עדיין</td></tr>`;
    return;
  }
  body.innerHTML = materials
    .map(
      (m) => `<tr>
        <td><strong>${esc(m.kind)}</strong></td>
        <td>${m.width} ס"מ</td>
        <td class="${m.quantity === 0 ? 'out-of-stock' : ''}">
          <div class="stepper">
            <button class="step" onclick="adjustMaterial(${m.id},-1)" ${m.quantity <= 0 ? 'disabled' : ''} title="הורדה ב-1">−</button>
            <span class="qnum">${m.quantity}</span>
            <button class="step" onclick="adjustMaterial(${m.id},1)" title="הוספה ב-1">+</button>
          </div>
        </td>
        <td>${esc(m.note) || '—'}</td>
        <td class="actions-cell">
          <button class="btn icon" onclick="openMaterialSuppliers(${m.id})">ספק${m.suppliers?.length ? ` (${m.suppliers.length})` : ''}</button>
          <button class="btn icon" onclick="editMaterial(${m.id})">עריכה</button>
          <button class="btn icon danger" onclick="removeMaterial(${m.id})">מחיקה</button>
        </td>
      </tr>`
    )
    .join('');
}

function fillWidthSelect(selected) {
  $('#m-width').innerHTML = ROLL_WIDTHS.map((w) => `<option value="${w}">${w} ס"מ</option>`).join('');
  if (selected) $('#m-width').value = selected;
}

function openMaterialModal(m = null) {
  $('#material-modal-title').textContent = m ? 'עריכת גליל לפלוטר' : 'גליל לפלוטר חדש';
  $('#m-id').value = m?.id || '';
  $('#m-kind').value = m?.kind || '';
  fillWidthSelect(m?.width || ROLL_WIDTHS[0]);
  $('#m-quantity').value = m?.quantity ?? 0;
  $('#m-note').value = m?.note || '';
  $('#material-modal').classList.remove('hidden');
}

window.editMaterial = (id) => openMaterialModal(materials.find((m) => m.id === id));

window.adjustMaterial = async (id, delta) => {
  const m = materials.find((x) => x.id === id);
  if (!m) return;
  try {
    const updated = await api('/materials/' + id, { method: 'PUT', body: JSON.stringify({ quantity: Math.max(0, m.quantity + delta) }) });
    const i = materials.findIndex((x) => x.id === id);
    if (i !== -1) materials[i] = updated;
    renderMaterials();
  } catch (e) {
    toast(e.message, 'error');
  }
};

window.removeMaterial = async (id) => {
  const m = materials.find((x) => x.id === id);
  if (!confirm(`למחוק "${m?.kind} ${m?.width} ס"מ"?`)) return;
  try {
    await api('/materials/' + id, { method: 'DELETE' });
    toast('נמחק', 'success');
    await loadMaterials();
  } catch (e) {
    toast(e.message, 'error');
  }
};

$('#add-roll-btn').addEventListener('click', () => openMaterialModal());
$('#material-cancel').addEventListener('click', () => $('#material-modal').classList.add('hidden'));
$('#material-modal').addEventListener('click', (e) => {
  if (e.target.id === 'material-modal') $('#material-modal').classList.add('hidden');
});

$('#material-save').addEventListener('click', async () => {
  const id = $('#m-id').value;
  const payload = {
    kind: $('#m-kind').value.trim() || 'גליל לפלוטר',
    width: Number($('#m-width').value),
    quantity: Number($('#m-quantity').value),
    note: $('#m-note').value,
  };
  try {
    if (id) {
      await api('/materials/' + id, { method: 'PUT', body: JSON.stringify(payload) });
      toast('הגליל עודכן', 'success');
    } else {
      await api('/materials', { method: 'POST', body: JSON.stringify(payload) });
      toast('הגליל נוסף', 'success');
    }
    $('#material-modal').classList.add('hidden');
    await loadMaterials();
  } catch (e) {
    toast(e.message, 'error');
  }
});

// ---------- ניהול עבודות ----------
let jobs = [];
let employees = [];
let jobImages = []; // תמונות ההזמנה הנערכת כעת
let currentShipping = null; // פרטי משלוח של ההזמנה הנערכת כעת

async function loadEmployees() {
  employees = await api('/employees');
}

function fillEmployeeSelect(selected = '') {
  const opts = ['<option value="">— ללא —</option>'].concat(
    employees.map((e) => `<option value="${esc(e)}">${esc(e)}</option>`)
  );
  if (selected && !employees.includes(selected)) opts.push(`<option value="${esc(selected)}">${esc(selected)}</option>`);
  $('#j-employee').innerHTML = opts.join('');
  $('#j-employee').value = selected;
}

// יצירת עובד חדש בחלון מעוצב; מחזיר Promise עם השם או null
let employeeResolve = null;
function promptNewEmployee() {
  return new Promise((resolve) => {
    employeeResolve = resolve;
    $('#emp-name').value = '';
    $('#employee-modal').classList.remove('hidden');
    $('#emp-name').focus();
  });
}
function closeEmployeeModal(result) {
  $('#employee-modal').classList.add('hidden');
  if (employeeResolve) { employeeResolve(result ?? null); employeeResolve = null; }
}
$('#emp-cancel').addEventListener('click', () => closeEmployeeModal(null));
$('#employee-modal').addEventListener('click', (e) => { if (e.target.id === 'employee-modal') closeEmployeeModal(null); });
$('#emp-name').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); $('#emp-save').click(); }
  if (e.key === 'Escape') closeEmployeeModal(null);
});
$('#emp-save').addEventListener('click', async () => {
  const name = $('#emp-name').value.trim();
  if (!name) return toast('יש להזין שם עובד', 'error');
  try {
    const created = await api('/employees', { method: 'POST', body: JSON.stringify({ name }) });
    await loadEmployees();
    toast('העובד נוסף', 'success');
    closeEmployeeModal(created.name);
  } catch (e) {
    toast(e.message, 'error');
  }
});
$('#add-employee-btn').addEventListener('click', async () => {
  const name = await promptNewEmployee();
  if (name) fillEmployeeSelect(name);
});

const fmtJobDate = (d) => new Date(d).toLocaleDateString('he-IL', { day: '2-digit', month: '2-digit', year: 'numeric' });

async function loadJobs() {
  jobs = await api('/jobs');
  renderJobs();
}

function renderJobs() {
  renderJobRows($('#jobs-body'), jobs.filter((j) => !j.completed), false);
  renderJobRows($('#jobs-done-body'), jobs.filter((j) => j.completed), true);
}

function renderJobRows(body, list, isDone) {
  if (!list.length) {
    body.innerHTML = `<tr><td colspan="9" class="empty" style="border:none">${isDone ? 'אין הזמנות שהושלמו' : 'אין הזמנות פעילות'}</td></tr>`;
    return;
  }
  const today = new Date(new Date().toDateString());
  const DAY = 86400000;
  body.innerHTML = list
    .map((j) => {
      const due = j.dueDate ? new Date(j.dueDate + 'T00:00:00') : null;
      const daysLeft = due ? Math.round((due - today) / DAY) : null;
      const overdue = !isDone && daysLeft !== null && daysLeft < 0;
      const dueSoon = !isDone && daysLeft !== null && daysLeft <= 1; // יום לפני המסירה ומטה
      const actions = isDone
        ? `<button class="btn icon" onclick="event.stopPropagation(); restoreJob(${j.id})">↩ החזר</button>
           <button class="btn icon danger" onclick="event.stopPropagation(); removeJob(${j.id})">מחיקה</button>`
        : `<button class="btn icon success-btn" onclick="event.stopPropagation(); completeJob(${j.id})">✓ הושלמה</button>
           <button class="btn icon" onclick="event.stopPropagation(); editJob(${j.id})">עריכה</button>
           <button class="btn icon danger" onclick="event.stopPropagation(); removeJob(${j.id})">מחיקה</button>`;
      return `<tr class="clickable ${isDone ? 'done-row' : ''} ${dueSoon ? 'due-soon' : ''}" onclick="viewJob(${j.id})">
        <td><div class="job-customer"><strong>${esc(j.customerName)}</strong><span class="job-badges">${j.urgent && !isDone ? '<span class="urgent-dot" title="דחוף"></span>' : ''}${j.shipping ? '<span class="ship-badge" title="כולל משלוח">🚚</span>' : ''}</span></div></td>
        <td>${j.customerPhone ? `<a href="${waLink(j.customerPhone)}" target="_blank" rel="noopener" class="sup-phone" onclick="event.stopPropagation()" title="פתח שיחה בוואטסאפ">💬 ${esc(j.customerPhone)}</a>` : '—'}</td>
        <td>${esc(j.info) || '—'}</td>
        <td>${esc(j.employee) || '—'}</td>
        <td class="${overdue ? 'overdue' : ''}">${j.dueDate ? fmtJobDate(j.dueDate) : '—'}</td>
        <td>${nis(j.price)}</td>
        <td>${j.paid ? '<span class="paid-yes">שולם</span>' : '<span class="paid-no">לא שולם</span>'}</td>
        <td>${j.images?.length ? `📷 ${j.images.length}` : '—'}</td>
        <td class="actions-cell">${actions}</td>
      </tr>`;
    })
    .join('');
}

window.completeJob = async (id) => {
  try {
    await api('/jobs/' + id, { method: 'PUT', body: JSON.stringify({ completed: true }) });
    toast('ההזמנה הושלמה', 'success');
    await loadJobs();
  } catch (e) {
    toast(e.message, 'error');
  }
};

window.restoreJob = async (id) => {
  try {
    await api('/jobs/' + id, { method: 'PUT', body: JSON.stringify({ completed: false }) });
    toast('ההזמנה הוחזרה לפעילות', 'success');
    await loadJobs();
  } catch (e) {
    toast(e.message, 'error');
  }
};

function renderJobImages() {
  $('#j-images-preview').innerHTML = jobImages
    .map(
      (src, i) => `<div class="job-thumb-wrap">
        <img class="job-thumb" src="${src}" alt="" />
        <button type="button" class="job-thumb-x" onclick="removeJobImage(${i})" title="הסר">×</button>
      </div>`
    )
    .join('');
}

window.removeJobImage = (i) => {
  jobImages.splice(i, 1);
  renderJobImages();
};

function openJobModal(j = null) {
  $('#job-modal-title').textContent = j ? 'עריכת הזמנה' : 'הזמנה חדשה';
  $('#j-id').value = j?.id || '';
  $('#j-customer').value = j?.customerName || '';
  $('#j-phone').value = j?.customerPhone || '';
  $('#j-info').value = j?.info || '';
  fillEmployeeSelect(j?.employee || '');
  $('#j-due').value = j?.dueDate || '';
  $('#j-price').value = j?.price ?? 0;
  $('#j-paid').checked = !!j?.paid;
  $('#j-urgent').checked = !!j?.urgent;
  $('#j-details').value = j?.details || '';
  $('#j-has-shirts').checked = !!(j?.shirts?.length);
  buildShirtsGrid(j?.shirts || []);
  toggleJobShirts();
  jobImages = j?.images ? [...j.images] : [];
  $('#j-images-file').value = '';
  renderJobImages();
  currentShipping = j?.shipping ? { ...j.shipping } : null;
  updateShippingBtn();
  $('#job-modal').classList.remove('hidden');
  $('#j-customer').focus();
}

// רשת מידות חולצות בהזמנה
function buildShirtsGrid(shirts) {
  const map = {};
  for (const s of shirts) map[s.size] = s.quantity;
  $('#j-shirts-grid').innerHTML = SIZES.map(
    (sz) => `<label class="size-cell">מידה ${sz}<input type="number" min="0" data-size="${sz}" value="${map[sz] || 0}" /></label>`
  ).join('');
}

function toggleJobShirts() {
  $('#j-shirts-grid').style.display = $('#j-has-shirts').checked ? 'grid' : 'none';
}

$('#j-has-shirts').addEventListener('change', toggleJobShirts);

// פרטי משלוח (חלון משנה בתוך יצירת ההזמנה)
function updateShippingBtn() {
  $('#j-shipping-btn').textContent = currentShipping ? '🚚 פרטי משלוח ✓' : '🚚 פרטי משלוח';
  $('#j-shipping-btn').classList.toggle('success-btn', !!currentShipping);
}

$('#j-shipping-btn').addEventListener('click', () => {
  $('#ship-name').value = currentShipping?.contactName || '';
  $('#ship-phone').value = currentShipping?.phone || '';
  $('#ship-city').value = currentShipping?.city || '';
  $('#ship-address').value = currentShipping?.address || '';
  $('#ship-notes').value = currentShipping?.notes || '';
  $('#shipping-modal').classList.remove('hidden');
  $('#ship-name').focus();
});

$('#ship-save').addEventListener('click', () => {
  const obj = {
    contactName: $('#ship-name').value.trim(),
    phone: $('#ship-phone').value.trim(),
    city: $('#ship-city').value.trim(),
    address: $('#ship-address').value.trim(),
    notes: $('#ship-notes').value.trim(),
  };
  currentShipping = obj.contactName || obj.phone || obj.city || obj.address || obj.notes ? obj : null;
  updateShippingBtn();
  $('#shipping-modal').classList.add('hidden');
});

$('#ship-clear').addEventListener('click', () => {
  currentShipping = null;
  updateShippingBtn();
  $('#shipping-modal').classList.add('hidden');
});

$('#ship-cancel').addEventListener('click', () => $('#shipping-modal').classList.add('hidden'));
$('#shipping-modal').addEventListener('click', (e) => {
  if (e.target.id === 'shipping-modal') $('#shipping-modal').classList.add('hidden');
});

window.editJob = (id) => openJobModal(jobs.find((j) => j.id === id));

// ---------- צפייה בהזמנה (לקריאה) ----------
let viewingJobId = null;

window.viewJob = (id) => openJobView(jobs.find((j) => j.id === id));

function openJobView(j) {
  if (!j) return;
  viewingJobId = j.id;
  $('#jv-title').textContent = 'הזמנה — ' + j.customerName;
  const overdue = j.dueDate && !j.paid && new Date(j.dueDate) < new Date(new Date().toDateString());
  const rows = [
    ['טלפון הלקוח', j.customerPhone ? `<a href="${waLink(j.customerPhone)}" target="_blank" rel="noopener" class="sup-phone" title="פתח שיחה בוואטסאפ">💬 ${esc(j.customerPhone)}</a>` : '—'],
    ['מידע על ההזמנה', esc(j.info) || '—'],
    ['עובד אחראי', esc(j.employee) || '—'],
    ['תאריך מסירה', j.dueDate ? `<span class="${overdue ? 'overdue' : ''}">${fmtJobDate(j.dueDate)}</span>` : '—'],
    ['מחיר', nis(j.price)],
    ['תשלום', j.paid ? '<span class="paid-yes">שולם</span>' : '<span class="paid-no">לא שולם</span>'],
  ];
  const meta = rows
    .map(([k, v]) => `<div class="jv-row"><span class="jv-key">${k}</span><span class="jv-val">${v}</span></div>`)
    .join('');
  const details = j.details
    ? `<div class="jv-section"><h3>פירוט העבודה</h3><div class="location-text">${esc(j.details)}</div></div>`
    : '';
  const images = j.images?.length
    ? `<div class="jv-section"><h3>תמונות (${j.images.length})</h3><div class="job-images">${j.images
        .map((src) => `<img class="job-view-img" src="${src}" alt="" />`)
        .join('')}</div></div>`
    : '';
  const urgentBadge = j.urgent ? '<div class="urgent-badge">🔴 דחוף</div>' : '';
  const sh = j.shipping;
  const shipping = sh
    ? `<div class="jv-section"><h3>🚚 פרטי משלוח</h3>
        <div class="jv-row"><span class="jv-key">איש קשר</span><span class="jv-val">${esc(sh.contactName) || '—'}</span></div>
        <div class="jv-row"><span class="jv-key">טלפון</span><span class="jv-val">${sh.phone ? `<a href="${waLink(sh.phone)}" target="_blank" rel="noopener" class="sup-phone">💬 ${esc(sh.phone)}</a>` : '—'}</span></div>
        <div class="jv-row"><span class="jv-key">עיר</span><span class="jv-val">${esc(sh.city) || '—'}</span></div>
        <div class="jv-row"><span class="jv-key">כתובת</span><span class="jv-val">${esc(sh.address) || '—'}</span></div>
        ${sh.notes ? `<div class="jv-row"><span class="jv-key">הערות</span><span class="jv-val">${esc(sh.notes)}</span></div>` : ''}
      </div>`
    : '';
  const shirts = j.shirts?.length
    ? `<div class="jv-section"><h3>הזמנת חולצות 👕</h3><div class="size-chips">${j.shirts
        .map((s) => `<div class="size-chip"><span class="sc-size">מידה ${esc(s.size)}</span><span class="sc-qty">${s.quantity}</span></div>`)
        .join('')}</div></div>`
    : '';
  $('#jv-body').innerHTML = urgentBadge + meta + shipping + shirts + details + images;
  $('#job-view-modal').classList.remove('hidden');
}

// לחיצה על תמונה בצפייה → תצוגה מוגדלת
$('#jv-body').addEventListener('click', (e) => {
  const img = e.target.closest('.job-view-img');
  if (!img) return;
  $('#lightbox-img').src = img.src;
  $('#lightbox').classList.remove('hidden');
});
$('#lightbox').addEventListener('click', () => $('#lightbox').classList.add('hidden'));

$('#jv-close').addEventListener('click', () => $('#job-view-modal').classList.add('hidden'));
$('#job-view-modal').addEventListener('click', (e) => {
  if (e.target.id === 'job-view-modal') $('#job-view-modal').classList.add('hidden');
});
$('#jv-edit').addEventListener('click', () => {
  $('#job-view-modal').classList.add('hidden');
  openJobModal(jobs.find((j) => j.id === viewingJobId));
});

window.removeJob = async (id) => {
  const j = jobs.find((x) => x.id === id);
  if (!confirm(`למחוק את ההזמנה של "${j?.customerName}"?`)) return;
  try {
    await api('/jobs/' + id, { method: 'DELETE' });
    toast('ההזמנה נמחקה', 'success');
    await loadJobs();
  } catch (e) {
    toast(e.message, 'error');
  }
};

$('#add-job-btn').addEventListener('click', () => openJobModal());
$('#job-cancel').addEventListener('click', () => $('#job-modal').classList.add('hidden'));
$('#job-modal').addEventListener('click', (e) => {
  if (e.target.id === 'job-modal') $('#job-modal').classList.add('hidden');
});

$('#j-images-file').addEventListener('change', async (e) => {
  const files = [...e.target.files];
  for (const f of files) {
    try {
      jobImages.push(await fileToResizedDataUrl(f, 800, 0.8));
    } catch {
      toast('שגיאה בטעינת תמונה', 'error');
    }
  }
  $('#j-images-file').value = '';
  renderJobImages();
});

$('#job-save').addEventListener('click', async () => {
  const id = $('#j-id').value;
  const payload = {
    customerName: $('#j-customer').value,
    customerPhone: $('#j-phone').value,
    info: $('#j-info').value,
    employee: $('#j-employee').value,
    dueDate: $('#j-due').value,
    price: Number($('#j-price').value),
    paid: $('#j-paid').checked,
    urgent: $('#j-urgent').checked,
    details: $('#j-details').value,
    images: jobImages,
    shirts: $('#j-has-shirts').checked
      ? [...$('#j-shirts-grid').querySelectorAll('input')].map((inp) => ({ size: inp.dataset.size, quantity: Number(inp.value) || 0 }))
      : [],
    shipping: currentShipping,
  };
  if (!payload.customerName.trim()) return toast('יש להזין שם לקוח', 'error');
  try {
    if (id) {
      await api('/jobs/' + id, { method: 'PUT', body: JSON.stringify(payload) });
      toast('ההזמנה עודכנה', 'success');
    } else {
      await api('/jobs', { method: 'POST', body: JSON.stringify(payload) });
      toast('ההזמנה נוצרה', 'success');
    }
    $('#job-modal').classList.add('hidden');
    await loadJobs();
  } catch (e) {
    toast(e.message, 'error');
  }
});

// ---------- הגדרות חברה (שם + לוגו) ----------
let settings = { companyName: 'מערכת ניהול מלאי', logo: '' };
let settingsLogo = ''; // הלוגו הנערך כעת

async function loadSettings() {
  settings = await api('/settings');
  applySettings();
}

function applySettings() {
  $('#brand-name').textContent = settings.companyName;
  document.title = settings.companyName;
  const logoEl = $('#brand-logo');
  if (settings.logo) {
    logoEl.innerHTML = `<img class="logo-img" src="${settings.logo}" alt="לוגו" />`;
  } else {
    logoEl.textContent = '📦';
  }
}

function renderSettingsLogoPreview() {
  const row = $('#set-logo-preview-row');
  if (settingsLogo) {
    $('#set-logo-preview').src = settingsLogo;
    row.style.display = 'flex';
  } else {
    row.style.display = 'none';
  }
}

$('#edit-brand-btn').addEventListener('click', () => {
  $('#set-company').value = settings.companyName;
  settingsLogo = settings.logo || '';
  $('#set-logo-file').value = '';
  renderSettingsLogoPreview();
  $('#settings-modal').classList.remove('hidden');
  $('#set-company').focus();
});

$('#set-logo-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    settingsLogo = await fileToResizedDataUrl(file, 240, 0.92, 'image/png');
    renderSettingsLogoPreview();
  } catch {
    toast('שגיאה בטעינת הלוגו', 'error');
  }
});

$('#set-logo-remove').addEventListener('click', () => {
  settingsLogo = '';
  $('#set-logo-file').value = '';
  renderSettingsLogoPreview();
});

$('#settings-cancel').addEventListener('click', () => $('#settings-modal').classList.add('hidden'));
$('#settings-modal').addEventListener('click', (e) => {
  if (e.target.id === 'settings-modal') $('#settings-modal').classList.add('hidden');
});

$('#settings-save').addEventListener('click', async () => {
  try {
    settings = await api('/settings', {
      method: 'PUT',
      body: JSON.stringify({ companyName: $('#set-company').value, logo: settingsLogo }),
    });
    applySettings();
    $('#settings-modal').classList.add('hidden');
    toast('ההגדרות נשמרו', 'success');
  } catch (e) {
    toast(e.message, 'error');
  }
});

// ---------- אימות (כניסה / יצירת מנהל ראשון) ----------
let authMode = 'login'; // 'login' או 'register' (הרשמה רק ליצירת מנהל ראשון)
let currentUser = null;

function showAuth() {
  $('#auth-screen').style.display = 'flex';
  $('#auth-error').textContent = '';
}
function hideAuth() {
  $('#auth-screen').style.display = 'none';
}
function showAuthExpired(msg) {
  authMode = 'login';
  updateAuthUI();
  $('#admin-page').style.display = 'none';
  showAuth();
  $('#auth-error').textContent = msg || 'תוקף המנוי הסתיים. יש לחדש את המנוי.';
}

function updateAuthUI() {
  const setup = authMode === 'register';
  $('#auth-title').textContent = setup ? 'יצירת מנהל ראשון' : 'כניסה למערכת';
  $('#auth-submit').textContent = setup ? 'צור מנהל' : 'כניסה';
  $('#auth-toggle').innerHTML = setup ? 'זהו חשבון המנהל הראשי של המערכת' : '';
  $('#auth-password').setAttribute('autocomplete', setup ? 'new-password' : 'current-password');
}

async function submitAuth() {
  const username = $('#auth-username').value.trim();
  const password = $('#auth-password').value;
  if (!username || !password) {
    $('#auth-error').textContent = 'יש למלא שם משתמש וסיסמה';
    return;
  }
  const path = authMode === 'login' ? '/auth/login' : '/auth/register';
  try {
    const res = await fetch('/api' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      $('#auth-error').textContent = data.error || 'שגיאה';
      return;
    }
    $('#auth-username').value = '';
    $('#auth-password').value = '';
    startApp(data.user);
  } catch {
    $('#auth-error').textContent = 'שגיאת תקשורת עם השרת';
  }
}

$('#auth-submit').addEventListener('click', submitAuth);
$('#auth-password').addEventListener('keydown', (e) => { if (e.key === 'Enter') submitAuth(); });
$('#auth-username').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#auth-password').focus(); });

$('#logout-btn').addEventListener('click', async () => {
  try { await fetch('/api/auth/logout', { method: 'POST' }); } catch {}
  showAuth();
  updateAuthUI();
});

function startApp(user) {
  currentUser = user;
  hideAuth();
  $('#current-user').textContent = '👤 ' + user.username;
  $('#admin-btn').style.display = user.role === 'admin' ? '' : 'none';
  // טוען את הנתונים של המשתמש המחובר
  loadSettings();
  loadSuppliers();
  loadEmployees();
  loadCategories().then(loadProducts).then(loadDashboard);
}

// ---------- עמוד ניהול משתמשים (מנהל) ----------
let newUserLogo = '';
let adminUsers = [];

async function loadAdminUsers() {
  adminUsers = await api('/admin/users');
  renderUsersList();
}

function renderUsersList() {
  $('#admin-users-list').innerHTML = adminUsers
    .map((u) => {
      const s = u.settings || {};
      const logo = s.logo ? `<img class="u-logo" src="${s.logo}" alt="" />` : '<div class="u-logo u-logo-empty">📦</div>';
      return `<div class="user-row" onclick="showUserDetail(${u.id})">
        ${logo}
        <div class="user-row-main">
          <strong>${esc(s.companyName || u.username)}</strong>
          <span class="muted">${esc(u.username)}${u.role === 'admin' ? ' · מנהל' : ''}</span>
        </div>
        ${u.expired ? '<span class="u-expired">מנוי פג</span>' : ''}
        <span class="user-row-arrow">‹</span>
      </div>`;
    })
    .join('');
}

let detailUserId = null;
let editUserLogo = '';

window.showUserDetail = (id) => {
  const u = adminUsers.find((x) => x.id === id);
  if (!u) return;
  detailUserId = id;
  const s = u.settings || {};
  const logo = s.logo ? `<img class="detail-logo" src="${s.logo}" alt="" />` : '<div class="detail-logo u-logo-empty">📦</div>';
  const row = (k, v) => `<div class="u-row"><span class="u-key">${k}</span><span>${v ? esc(v) : '—'}</span></div>`;
  $('#user-detail').innerHTML = `
    <div class="detail-head">
      ${logo}
      <div>
        <h2>${esc(s.companyName || u.username)}</h2>
        ${u.role === 'admin' ? '<span class="u-admin">מנהל</span>' : ''}
      </div>
      <button class="btn" onclick="editUserStart()">✏️ עריכה</button>
    </div>
    <div class="detail-section">
      <h3>פרטי החברה</h3>
      ${row('שם החברה', s.companyName)}
      ${row('מספר עוסק', s.businessNumber)}
      ${row('טלפון', s.phone)}
      ${row('כתובת', s.address)}
    </div>
    <div class="detail-section">
      <h3>פרטי התחברות</h3>
      ${row('שם משתמש', u.username)}
      ${row('סיסמה', u.password)}
      ${row('אימייל', u.email)}
    </div>
    <div class="detail-section">
      <h3>מנוי</h3>
      <div class="u-row"><span class="u-key">בתוקף עד</span><span>${u.subscriptionUntil ? fmtJobDate(u.subscriptionUntil) : 'ללא הגבלה'}</span></div>
      <div class="u-row"><span class="u-key">סטטוס</span><span>${u.role === 'admin' ? '<span class="paid-yes">מנהל — ללא הגבלה</span>' : u.expired ? '<span class="paid-no">פג תוקף</span>' : '<span class="paid-yes">פעיל</span>'}</span></div>
    </div>
    ${u.role === 'admin' ? '' : `<button class="btn danger" onclick="deleteUser(${u.id})">מחיקת המשתמש</button>`}
  `;
  $('#user-detail').style.display = 'block';
  $('#user-edit-form').style.display = 'none';
  $('#admin-list-view').style.display = 'none';
  $('#admin-detail-view').style.display = 'block';
};

function renderEditUserLogo() {
  const r = $('#eu-logo-row');
  if (editUserLogo) { $('#eu-logo-preview').src = editUserLogo; r.style.display = 'flex'; }
  else r.style.display = 'none';
}

window.editUserStart = () => {
  const u = adminUsers.find((x) => x.id === detailUserId);
  if (!u) return;
  const s = u.settings || {};
  $('#eu-company').value = s.companyName || '';
  $('#eu-business').value = s.businessNumber || '';
  $('#eu-phone').value = s.phone || '';
  $('#eu-address').value = s.address || '';
  $('#eu-username').value = u.username || '';
  $('#eu-password').value = '';
  $('#eu-email').value = u.email || '';
  $('#eu-subscription').value = u.subscriptionUntil || '';
  $('#eu-logo-file').value = '';
  editUserLogo = s.logo || '';
  renderEditUserLogo();
  $('#user-detail').style.display = 'none';
  $('#user-edit-form').style.display = 'flex';
};

$('#eu-logo-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try { editUserLogo = await fileToResizedDataUrl(file, 240, 0.92, 'image/png'); renderEditUserLogo(); }
  catch { toast('שגיאה בטעינת הלוגו', 'error'); }
});
$('#eu-logo-remove').addEventListener('click', () => { editUserLogo = ''; $('#eu-logo-file').value = ''; renderEditUserLogo(); });
$('#eu-cancel').addEventListener('click', () => showUserDetail(detailUserId));

$('#eu-save').addEventListener('click', async () => {
  const payload = {
    companyName: $('#eu-company').value.trim(),
    businessNumber: $('#eu-business').value.trim(),
    phone: $('#eu-phone').value.trim(),
    address: $('#eu-address').value.trim(),
    username: $('#eu-username').value.trim(),
    email: $('#eu-email').value.trim(),
    subscriptionUntil: $('#eu-subscription').value,
    logo: editUserLogo,
  };
  const pw = $('#eu-password').value;
  if (pw) payload.password = pw;
  if (!payload.username) return toast('שם משתמש הוא שדה חובה', 'error');
  try {
    await api('/admin/users/' + detailUserId, { method: 'PUT', body: JSON.stringify(payload) });
    toast('הפרטים עודכנו', 'success');
    await loadAdminUsers();
    showUserDetail(detailUserId);
  } catch (e) {
    toast(e.message, 'error');
  }
});

$('#detail-back').addEventListener('click', () => {
  $('#admin-detail-view').style.display = 'none';
  $('#admin-list-view').style.display = 'block';
});

window.deleteUser = async (id) => {
  if (!confirm('למחוק את המשתמש ואת כל הנתונים שלו? פעולה בלתי הפיכה.')) return;
  try {
    await api('/admin/users/' + id, { method: 'DELETE' });
    toast('המשתמש נמחק', 'success');
    $('#admin-detail-view').style.display = 'none';
    $('#admin-list-view').style.display = 'block';
    loadAdminUsers();
  } catch (e) {
    toast(e.message, 'error');
  }
};

function showAdminPage() {
  $('#admin-detail-view').style.display = 'none';
  $('#admin-list-view').style.display = 'block';
  hideNewUserForm();
  loadAdminUsers();
  $('#admin-page').style.display = 'block';
}
$('#admin-btn').addEventListener('click', showAdminPage);
$('#admin-back').addEventListener('click', () => { $('#admin-page').style.display = 'none'; });

function hideNewUserForm() {
  $('#new-user-form').style.display = 'none';
}
function renderNewUserLogo() {
  const row = $('#nu-logo-row');
  if (newUserLogo) { $('#nu-logo-preview').src = newUserLogo; row.style.display = 'flex'; }
  else row.style.display = 'none';
}
$('#new-user-btn').addEventListener('click', () => {
  ['nu-company', 'nu-business', 'nu-phone', 'nu-address', 'nu-username', 'nu-password', 'nu-email', 'nu-subscription', 'nu-logo-file'].forEach((id) => { $('#' + id).value = ''; });
  newUserLogo = '';
  renderNewUserLogo();
  $('#new-user-form').style.display = 'block';
  $('#nu-company').focus();
});
$('#nu-cancel').addEventListener('click', hideNewUserForm);
$('#nu-logo-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try { newUserLogo = await fileToResizedDataUrl(file, 240, 0.92, 'image/png'); renderNewUserLogo(); }
  catch { toast('שגיאה בטעינת הלוגו', 'error'); }
});
$('#nu-logo-remove').addEventListener('click', () => { newUserLogo = ''; $('#nu-logo-file').value = ''; renderNewUserLogo(); });

$('#nu-create').addEventListener('click', async () => {
  const payload = {
    companyName: $('#nu-company').value.trim(),
    businessNumber: $('#nu-business').value.trim(),
    phone: $('#nu-phone').value.trim(),
    address: $('#nu-address').value.trim(),
    username: $('#nu-username').value.trim(),
    password: $('#nu-password').value,
    email: $('#nu-email').value.trim(),
    subscriptionUntil: $('#nu-subscription').value,
    logo: newUserLogo,
  };
  if (!payload.username || !payload.password) return toast('שם משתמש וסיסמה הם שדות חובה', 'error');
  try {
    await api('/admin/users', { method: 'POST', body: JSON.stringify(payload) });
    toast('המשתמש נוצר', 'success');
    hideNewUserForm();
    loadAdminUsers();
  } catch (e) {
    toast(e.message, 'error');
  }
});

// אתחול: בדיקה אם כבר מחובר; אחרת כניסה / יצירת מנהל ראשון
(async () => {
  try {
    const res = await fetch('/api/auth/me');
    if (res.ok) {
      startApp((await res.json()).user);
      return;
    }
    const body = await res.json().catch(() => ({}));
    if (res.status === 403 && body.expired) {
      authMode = 'login';
      updateAuthUI();
      showAuth();
      $('#auth-error').textContent = body.error;
      return;
    }
    const st = await (await fetch('/api/auth/status')).json();
    authMode = st.setup ? 'register' : 'login';
  } catch {
    authMode = 'login';
  }
  updateAuthUI();
  showAuth();
})();
