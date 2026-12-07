'use strict';

/* ==========================================================================
   ESTOQUE DE INGREDIENTES
   Cada compra vira um "lote": produto, quantidade, preço pago, data da compra
   e validade. O estoque de um produto é a soma do que sobrou dos lotes.

   Baixa (uso): sempre gasta primeiro o lote que vence antes (e, empatando,
   o comprado antes). Pode ser manual ou automática ao lançar uma Produção na
   aba Vendas (tira os ingredientes da receita proporcionalmente).

   As quantidades ficam guardadas na unidade base: g, ml ou un
   (1 kg = 1000 g, 1 L = 1000 ml).
   ========================================================================== */

const STOCK_KEY = 'doces_estoque_v1';
const SOON_DAYS = 7;

let stockFilter = 'all';
let stStorageTouched = false;
let editingLotId = null;      // compra sendo editada no formulário
let stLeftTouched = false;
const USE_KINDS = { producao: 'Produção', manual: 'Baixa manual', ajuste: 'Ajuste' };
const openProducts = new Set();

// ---------------------------------------------------------------- dados
function getStock() {
  const list = readJSON(STOCK_KEY, []);
  return Array.isArray(list) ? list.filter((l) => l && l.id) : [];
}

function setStock(list) {
  return writeJSON(STOCK_KEY, list);
}

const stockKey = (name, unit) => `${String(name || '').trim().toLowerCase()}|${unit}`;

/** Dias até a validade (negativo = vencido); null quando não tem validade */
function daysUntil(iso) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(iso || ''))) return null;
  const [y, m, d] = iso.split('-').map(Number);
  const [ty, tm, td] = todayISO().split('-').map(Number);
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(ty, tm - 1, td)) / 86400000);
}

function expiryInfo(iso) {
  const d = daysUntil(iso);
  if (d === null) return { cls: 'none', text: 'sem validade', days: null };
  const when = fmtDate(iso);
  if (d < 0) return { cls: 'bad', text: `venceu em ${when}`, days: d };
  if (d === 0) return { cls: 'bad', text: 'vence hoje', days: d };
  if (d <= SOON_DAYS) return { cls: 'soon', text: `vence em ${d} ${d === 1 ? 'dia' : 'dias'} (${when})`, days: d };
  return { cls: 'ok', text: `vence ${when}`, days: d };
}

/** Mostra a quantidade de um jeito fácil de ler: 1.500 g -> 1,5 kg */
function fmtStockQty(n, unit) {
  if (unit === 'g' && Math.abs(n) >= 1000) return `${qty(n / 1000)} kg`;
  if (unit === 'ml' && Math.abs(n) >= 1000) return `${qty(n / 1000)} L`;
  return `${qty(n)} ${unit}`;
}

/** Agrupa os lotes por produto */
function stockProducts(list = getStock()) {
  const map = new Map();
  list.forEach((l) => {
    const k = stockKey(l.name, l.unit);
    if (!map.has(k)) map.set(k, { key: k, name: l.name, unit: l.unit, lots: [], left: 0, value: 0 });
    const p = map.get(k);
    p.lots.push(l);
    const left = Math.max(0, parseNum(l.qtyLeft));
    p.left += left;
    const unitPrice = parseNum(l.qtyInitial) > 0 ? parseNum(l.price) / parseNum(l.qtyInitial) : 0;
    p.value += left * unitPrice;
  });
  map.forEach((p) => {
    p.lots.sort(lotOrder);
    const active = p.lots.filter((l) => parseNum(l.qtyLeft) > 0);
    p.activeLots = active;
    const withExp = active.filter((l) => daysUntil(l.expiry) !== null);
    p.next = withExp.length ? withExp.reduce((a, b) => (a.expiry <= b.expiry ? a : b)) : null;
    p.expiredQty = active.filter((l) => { const d = daysUntil(l.expiry); return d !== null && d < 0; })
      .reduce((s, l) => s + parseNum(l.qtyLeft), 0);
    const d = p.next ? daysUntil(p.next.expiry) : null;
    p.status = !active.length ? 'empty' : d !== null && d <= 0 ? 'expired' : d !== null && d <= SOON_DAYS ? 'soon' : 'ok';
  });
  return [...map.values()];
}

/** Ordem de uso: vence antes primeiro; sem validade por último; empate = comprado antes */
function lotOrder(a, b) {
  const ea = a.expiry || '9999-12-31';
  const eb = b.expiry || '9999-12-31';
  return ea.localeCompare(eb) || String(a.buyDate).localeCompare(String(b.buyDate)) || String(a.createdAt).localeCompare(String(b.createdAt));
}

/**
 * Tira uma quantidade do estoque de um produto (na unidade base).
 * Retorna quanto conseguiu tirar, quanto faltou e de quais lotes saiu.
 */
function consumeStock(list, key, amount, skipExpired = false, use = {}, lotId = null) {
  let lots = list
    .filter((l) => stockKey(l.name, l.unit) === key && parseNum(l.qtyLeft) > 0)
    .filter((l) => { if (!skipExpired) return true; const d = daysUntil(l.expiry); return d === null || d >= 0; })
    .sort(lotOrder);
  // Lote escolhido: sai dele primeiro; se não der, o resto sai dos outros (vence antes primeiro)
  if (lotId) lots = [...lots.filter((l) => l.id === lotId), ...lots.filter((l) => l.id !== lotId)];
  let rest = amount;
  const taken = [];
  for (const l of lots) {
    if (rest <= 1e-9) break;
    const t = Math.round(Math.min(parseNum(l.qtyLeft), rest) * 1000) / 1000;
    if (t <= 0) continue;
    l.qtyLeft = Math.round((parseNum(l.qtyLeft) - t) * 1000) / 1000;
    rest -= t;
    const useId = newId();
    if (!Array.isArray(l.uses)) l.uses = [];
    l.uses.push({ id: useId, date: use.date || todayISO(), qty: t, kind: use.kind || 'manual', note: use.note || '', ref: use.ref || '', at: new Date().toISOString() });
    taken.push({ id: l.id, qty: t, useId });
  }
  return { used: amount - Math.max(0, rest), missing: Math.max(0, rest), taken };
}

/** Quanto já foi usado de uma compra: o que está no histórico e o que saiu antes do histórico existir */
function lotUsage(l) {
  const total = Math.max(0, parseNum(l.qtyInitial) - parseNum(l.qtyLeft));
  const recorded = (Array.isArray(l.uses) ? l.uses : []).reduce((s, u) => s + parseNum(u.qty), 0);
  return { total, recorded, untracked: Math.max(0, Math.round((total - recorded) * 1000) / 1000) };
}

const lotUnitPrice = (l) => (parseNum(l.qtyInitial) > 0 ? parseNum(l.price) / parseNum(l.qtyInitial) : 0);

/** Devolve ao estoque o que uma baixa tirou (ao excluir uma produção) */
function restoreStock(takenByItem, ref) {
  if (!Array.isArray(takenByItem) || !takenByItem.length) return 0;
  const list = getStock();
  let n = 0;
  takenByItem.forEach((item) => (item.taken || []).forEach((t) => {
    const lot = list.find((l) => l.id === t.id);
    if (!lot) return;
    lot.qtyLeft = Math.round((parseNum(lot.qtyLeft) + parseNum(t.qty)) * 1000) / 1000;
    if (Array.isArray(lot.uses)) lot.uses = lot.uses.filter((u) => !(t.useId ? u.id === t.useId : ref && u.ref === ref));
    n++;
  }));
  setStock(list);
  return n;
}

/** Ingredientes de uma receita que existem no estoque, para uma produção de `units` unidades */
function recipeStockNeeds(recipeId, units) {
  const raw = getRecipes().find((r) => r.id === recipeId);
  if (!raw) return [];
  const r = normalizeRecipe(raw);
  const factor = units / Math.max(1, r.yield);
  const products = new Map(stockProducts().map((p) => [p.key, p]));
  const needs = [];
  r.ingredients.forEach((it) => {
    if (!it.name.trim() || !(parseNum(it.used) > 0)) return;
    const unit = baseUnit(it.pkgUnit);
    const key = stockKey(it.name, unit);
    if (!products.has(key)) return;               // ingrediente que você não controla no estoque
    const p = products.get(key);
    const haveValid = p.activeLots.filter((l) => { const d = daysUntil(l.expiry); return d === null || d >= 0; })
      .reduce((s, l) => s + parseNum(l.qtyLeft), 0);
    needs.push({ key, name: it.name.trim(), unit, amount: parseNum(it.used) * factor, have: haveValid, haveValid });
  });
  return needs;
}

/** Baixa automática ao lançar uma produção. Retorna o que foi tirado (para poder desfazer). */
function stockOutForProduction(recipeId, units, ref, note) {
  const needs = recipeStockNeeds(recipeId, units);
  if (!needs.length) return { items: [], short: [] };
  const list = getStock();
  const items = [];
  const short = [];
  needs.forEach((n) => {
    const res = consumeStock(list, n.key, n.amount, true, { kind: 'producao', ref, note });  // produção nunca usa lote vencido
    items.push({ key: n.key, name: n.name, unit: n.unit, amount: Math.round(n.amount * 1000) / 1000, taken: res.taken });
    if (res.missing > 0.0005) {
      const onlyExpired = n.have > 0 && n.haveValid < n.amount;
      short.push(`${n.name} (faltou ${fmtStockQty(res.missing, n.unit)}${onlyExpired && n.haveValid === 0 ? ', só tem lote vencido' : ''})`);
    }
  });
  setStock(list);
  return { items, short };
}

// ---------------------------------------------------------------- formulário de compra
function readPurchase() {
  const packs = Math.max(0, parseNum($('stPacks').value) || 1);
  const packQty = Math.max(0, parseNum($('stPackQty').value));
  const unitSel = $('stUnit').value;
  const packPrice = Math.max(0, parseNum($('stPackPrice').value));
  const unit = baseUnit(unitSel);
  const total = packs * packQty * unitFactor(unitSel);
  return {
    name: $('stName').value.trim(),
    buyDate: $('stBuyDate').value || todayISO(),
    expiry: $('stExpiry').value || '',
    packs, packQty, unitSel, packPrice, unit,
    qty: Math.round(total * 1000) / 1000,
    price: Math.round(packs * packPrice * 100) / 100,
    note: $('stNote').value.trim(),
    storage: $('stStorage').value
  };
}

/** Sugere onde guardar pelo nome do produto (até a pessoa escolher outro) */
function suggestPurchaseStorage() {
  const sug = typeof ingredientStorage === 'function' ? ingredientStorage($('stName').value) : null;
  if (!stStorageTouched) $('stStorage').value = sug ? sug.place : '';
  const place = $('stStorage').value;
  const tip = place && typeof PLACES !== 'undefined' ? PLACES[place].tip : '';
  setText('stStorageHint', [sug && sug.note ? `${capitalize(sug.note)}.` : '', tip].filter(Boolean).join(' '));
}

function updatePurchasePreview() {
  const p = readPurchase();
  const el = $('stPreview');
  el.classList.remove('warn');
  if (!(p.packQty > 0)) { el.textContent = ''; return; }
  const parts = [`${qty(p.packs)} × ${qty(p.packQty)} ${p.unitSel} = ${fmtStockQty(p.qty, p.unit)}`];
  if (p.packPrice > 0) parts.push(`total ${brl(p.price)} (${brl(p.price / p.qty, 4)} por ${p.unit})`);
  if (p.expiry) {
    const e = expiryInfo(p.expiry);
    parts.push(e.text);
    if (e.cls === 'bad' || e.cls === 'soon') el.classList.add('warn');
  }
  el.textContent = parts.join(' · ');
}

/** Quando escolhe um produto já conhecido, preenche tamanho, unidade e preço da última compra */
function fillPurchaseFromKnown() {
  const name = $('stName').value.trim().toLowerCase();
  if (!name) return;
  const lib = getLibrary()[name];
  if (lib) {
    if (!$('stPackQty').value) $('stPackQty').value = numToInput(lib.pkgQty);
    if (UNIT_OPTIONS.includes(lib.pkgUnit)) $('stUnit').value = lib.pkgUnit;
    if (!$('stPackPrice').value) $('stPackPrice').value = moneyToInput(lib.price);
  }
  suggestPurchaseStorage();
  updatePurchasePreview();
}

function addPurchase() {
  const p = readPurchase();
  if (!p.name) { toast('Escreva o nome do produto.', 'error'); $('stName').focus(); return; }
  if (!(p.packQty > 0)) { toast('Informe o tamanho da embalagem (ex.: 395 g).', 'error'); $('stPackQty').focus(); return; }
  if (p.expiry && p.expiry < p.buyDate) { toast('A validade está antes da data da compra. Confira as datas.', 'error'); $('stExpiry').focus(); return; }

  const list = getStock();
  if (editingLotId) { saveLotEdit(list, p); return; }
  // Se já existe o produto com outra unidade (ex.: g e ml), avisa para não misturar
  const other = stockProducts(list).find((x) => x.name.trim().toLowerCase() === p.name.toLowerCase() && x.unit !== p.unit && x.left > 0);
  if (other && !confirm(`"${p.name}" já está no estoque em ${other.unit}. Registrar esta compra em ${p.unit} vai criar um item separado. Continuar?`)) return;

  list.push({
    id: newId(), name: p.name, unit: p.unit,
    qtyInitial: p.qty, qtyLeft: p.qty, price: p.price,
    packs: p.packs, packQty: p.packQty, packUnit: p.unitSel,
    buyDate: p.buyDate, expiry: p.expiry, note: p.note, storage: p.storage,
    createdAt: new Date().toISOString()
  });
  if (!setStock(list)) return;

  // Atualiza o preço no cadastro de ingredientes (usado nas receitas)
  if (p.packPrice > 0) saveToLibrary([{ name: p.name, price: p.packPrice, pkgQty: p.packQty, pkgUnit: p.unitSel }]);

  ['stPacks', 'stPackQty', 'stPackPrice', 'stExpiry', 'stNote', 'stName'].forEach((id) => { $(id).value = ''; });
  stStorageTouched = false;
  suggestPurchaseStorage();
  $('stPreview').textContent = '';
  openProducts.add(stockKey(p.name, p.unit));
  renderStock();
  toast(`Compra registrada: ${p.name} +${fmtStockQty(p.qty, p.unit)}.`);
  $('stName').focus();
}

// ---------------------------------------------------------------- editar uma compra
function startEditLot(id) {
  const lot = getStock().find((l) => l.id === id);
  if (!lot) return;
  editingLotId = id;
  stLeftTouched = false;
  const packs = parseNum(lot.packs) || 1;
  $('stName').value = lot.name;
  $('stBuyDate').value = lot.buyDate || '';
  $('stExpiry').value = lot.expiry || '';
  $('stPacks').value = numToInput(packs);
  $('stPackQty').value = numToInput(parseNum(lot.packQty) || parseNum(lot.qtyInitial));
  $('stUnit').value = UNIT_OPTIONS.includes(lot.packUnit) ? lot.packUnit : lot.unit;
  $('stPackPrice').value = numToInput(parseNum(lot.price) / packs) || '0';
  $('stNote').value = lot.note || '';
  $('stStorage').value = lot.storage || '';
  stStorageTouched = !!lot.storage;
  $('stLeft').value = numToInput(parseNum(lot.qtyLeft)) || '0';
  openPurchaseForm();
  setText('stFormTitle', `Editar compra: ${lot.name}`);
  setText('stAdd', 'Salvar alterações');
  $('stCancelEdit').hidden = false;
  $('stLeftWrap').hidden = false;
  $('stFormCard').classList.add('editing');
  updateLeftField();
  suggestPurchaseStorage();
  updatePurchasePreview();
  $('stFormCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
  setTimeout(() => $('stName').focus({ preventScroll: true }), 300);
}

function openPurchaseForm() {
  $('stFormCard').hidden = false;
  $('stOpenForm').hidden = true;
}

function closePurchaseForm() {
  if (editingLotId) cancelEditLot();
  $('stFormCard').hidden = true;
  $('stOpenForm').hidden = false;
}

function cancelEditLot() {
  editingLotId = null;
  stLeftTouched = false;
  ['stPacks', 'stPackQty', 'stPackPrice', 'stExpiry', 'stNote', 'stName', 'stLeft'].forEach((id) => { $(id).value = ''; });
  $('stBuyDate').value = todayISO();
  setText('stFormTitle', 'Registrar compra');
  setText('stAdd', 'Registrar compra');
  $('stCancelEdit').hidden = true;
  $('stLeftWrap').hidden = true;
  $('stFormCard').classList.remove('editing');
  stStorageTouched = false;
  suggestPurchaseStorage();
  updatePurchasePreview();
}

/** No modo edição: se mudar a quantidade comprada, o que já foi usado continua igual */
function updateLeftField() {
  if (!editingLotId) return;
  const lot = getStock().find((l) => l.id === editingLotId);
  if (!lot) return;
  const p = readPurchase();
  const used = lotUsage(lot).total;
  if (!stLeftTouched) $('stLeft').value = numToInput(Math.max(0, p.qty - used)) || '0';
  setText('stLeftUnit', p.unit);
  setText('stLeftHelp', `Já usou ${fmtStockQty(used, lot.unit)} desta compra. Se contar e o número for outro, corrija aqui: a diferença entra no histórico como ajuste.`);
}

function saveLotEdit(list, p) {
  const lot = list.find((l) => l.id === editingLotId);
  if (!lot) { cancelEditLot(); return; }
  let left = Math.max(0, parseNum($('stLeft').value));
  if (left > p.qty) { toast(`O que resta (${fmtStockQty(left, p.unit)}) não pode ser maior que o comprado (${fmtStockQty(p.qty, p.unit)}).`, 'error'); $('stLeft').focus(); return; }
  const before = { left: parseNum(lot.qtyLeft), used: lotUsage(lot).total };
  Object.assign(lot, {
    name: p.name, unit: p.unit, qtyInitial: p.qty, price: p.price,
    packs: p.packs, packQty: p.packQty, packUnit: p.unitSel,
    buyDate: p.buyDate, expiry: p.expiry, note: p.note, storage: p.storage,
    updatedAt: new Date().toISOString()
  });
  left = Math.round(left * 1000) / 1000;
  // Diferença no que já foi usado (contagem diferente) vira um ajuste no histórico
  const usedNow = Math.round((p.qty - left) * 1000) / 1000;
  const diff = Math.round((usedNow - before.used) * 1000) / 1000;
  if (stLeftTouched && Math.abs(diff) > 0.0005) {
    if (!Array.isArray(lot.uses)) lot.uses = [];
    lot.uses.push({ id: newId(), date: todayISO(), qty: diff, kind: 'ajuste', note: diff > 0 ? 'contagem: tinha menos' : 'contagem: tinha mais', at: new Date().toISOString() });
  }
  lot.qtyLeft = left;
  if (!setStock(list)) return;
  if (p.packPrice > 0) saveToLibrary([{ name: p.name, price: p.packPrice, pkgQty: p.packQty, pkgUnit: p.unitSel }]);
  openProducts.add(stockKey(p.name, p.unit));
  cancelEditLot();
  closePurchaseForm();
  renderStock();
  toast(`Compra de ${p.name} atualizada.`);
}

// ---------------------------------------------------------------- tela
function renderStockBadge() {
  const prods = stockProducts();
  const n = prods.filter((p) => p.status === 'expired' || p.status === 'soon').length
    + (typeof finishedAlertCount === 'function' ? finishedAlertCount() : 0);
  if (typeof renderExpiryAlert === 'function') renderExpiryAlert();
  const b = $('stockBadge');
  if (!b) return;
  b.textContent = String(n);
  b.hidden = !n;
}

function renderStock() {
  renderStockBadge();
  if (!$('viewStock') || $('viewStock').hidden) return;

  const all = stockProducts();
  renderStockSummary(all);
  renderStockHistory(all);
  const active = all.filter((p) => p.left > 0);
  const lotsActive = active.flatMap((p) => p.activeLots);
  const soonLots = lotsActive.filter((l) => { const d = daysUntil(l.expiry); return d !== null && d >= 0 && d <= SOON_DAYS; });
  const expLots = lotsActive.filter((l) => { const d = daysUntil(l.expiry); return d !== null && d < 0; });
  const value = active.reduce((s, p) => s + p.value, 0);
  const expValue = expLots.reduce((s, l) => s + parseNum(l.qtyLeft) * (parseNum(l.qtyInitial) ? parseNum(l.price) / parseNum(l.qtyInitial) : 0), 0);

  countTo('stProducts', active.length, (n) => String(Math.round(n)));
  setText('stProductsSub', all.length - active.length ? `${all.length - active.length} acabaram` : `${lotsActive.length} ${lotsActive.length === 1 ? 'lote' : 'lotes'}`);
  countTo('stValue', value, brl);
  setText('stSoon', String(soonLots.length));
  setText('stSoonSub', soonLots.length ? [...new Set(soonLots.map((l) => l.name))].slice(0, 3).join(', ') : 'nada vencendo');
  setText('stExpired', String(expLots.length));
  setText('stExpiredSub', expLots.length ? `${brl(expValue)} perdidos` : 'nenhum vencido');
  $('stSoonCard').className = 'kpi' + (soonLots.length ? ' warn' : '');
  $('stExpiredCard').className = 'kpi' + (expLots.length ? ' bad' : '');

  // O aviso só aparece quando precisa de atenção
  const banner = $('stockStatus');
  banner.className = 'status-banner';
  banner.hidden = false;
  if (!all.length) {
    banner.textContent = 'Nenhuma compra registrada ainda. Toque em "+ Registrar compra" para cadastrar o que você tem em casa.';
  } else if (expLots.length) {
    banner.classList.add('bad');
    banner.textContent = `Vencido: ${[...new Set(expLots.map((l) => l.name))].join(', ')}. Confira e dê baixa para não usar por engano.`;
  } else if (soonLots.length) {
    banner.classList.add('warn');
    banner.textContent = `Use logo: ${soonLots.map((l) => `${l.name} (${expiryInfo(l.expiry).text})`).join(', ')}.`;
  } else {
    banner.hidden = true;
  }

  document.querySelectorAll('#stFilter .chip').forEach((c) => c.classList.toggle('active', c.dataset.f === stockFilter));
  const q = $('stSearch').value.trim().toLowerCase();
  const rank = { expired: 0, soon: 1, ok: 2, empty: 3 };
  const shown = all
    .filter((p) => stockFilter === 'all' ? p.status !== 'empty' || q : p.status === stockFilter)
    .filter((p) => !q || p.name.toLowerCase().includes(q))
    .sort((a, b) => rank[a.status] - rank[b.status] || a.name.localeCompare(b.name, 'pt-BR'));

  const box = $('stockList');
  if (!shown.length) {
    const msg = { all: 'Nenhum produto no estoque.', soon: 'Nada vencendo nos próximos 7 dias.', expired: 'Nenhum lote vencido.', empty: 'Nenhum produto acabou.' };
    box.innerHTML = `<div class="empty">${esc(q ? 'Nenhum produto encontrado.' : msg[stockFilter])}</div>`;
    return;
  }

  box.innerHTML = shown.map((p) => {
    const e = p.next ? expiryInfo(p.next.expiry) : null;
    const pill = p.status === 'empty'
      ? '<span class="exp none">acabou</span>'
      : e ? `<span class="exp ${e.cls}">${esc(e.text)}</span>` : '<span class="exp none">sem validade</span>';
    const open = openProducts.has(p.key);
    const lastLot = p.lots.slice().sort((a, b) => String(b.buyDate).localeCompare(String(a.buyDate)))[0] || {};
    const sug = typeof ingredientStorage === 'function' ? ingredientStorage(p.name) : null;
    const place = lastLot.storage || (sug ? sug.place : '');
    const initActive = p.activeLots.reduce((s, l) => s + parseNum(l.qtyInitial), 0);
    const pctLeft = initActive > 0 ? Math.round((p.left / initActive) * 100) : 0;
    const bought = p.lots.reduce((s, l) => s + parseNum(l.qtyInitial), 0);
    const usedAll = p.lots.reduce((s, l) => s + lotUsage(l).total, 0);
    const lots = p.lots.map((l) => {
      const le = expiryInfo(l.expiry);
      const empty = !(parseNum(l.qtyLeft) > 0);
      const u = lotUsage(l);
      return `<tr class="${empty ? 'lot-empty' : ''}${editingLotId === l.id ? ' editing-row' : ''}">
        <td class="l nowrap">${esc(fmtDate(l.buyDate))}${l.note ? `<small>${esc(l.note)}</small>` : ''}</td>
        <td class="l"><span class="exp ${empty ? 'none' : le.cls}">${esc(l.expiry ? fmtDate(l.expiry) : 'sem validade')}</span></td>
        <td class="nowrap" data-label="Comprou">${esc(fmtStockQty(parseNum(l.qtyInitial), l.unit))}</td>
        <td class="nowrap" data-label="Usou">${u.total ? esc(fmtStockQty(u.total, l.unit)) : '—'}</td>
        <td class="nowrap" data-label="Resta"><b>${esc(fmtStockQty(parseNum(l.qtyLeft), l.unit))}</b></td>
        <td class="nowrap" data-label="Pago">${esc(brl(parseNum(l.price)))}</td>
        <td class="lot-btns">
          ${empty ? '' : `<button type="button" class="btn btn-soft btn-xs" data-picklot="${esc(l.id)}" data-key="${esc(p.key)}" title="Dar baixa desta compra">Baixa</button>`}
          <button type="button" class="btn btn-soft btn-xs" data-editlot="${esc(l.id)}">Editar</button>
          <button type="button" class="icon-btn" data-dellot="${esc(l.id)}" title="Excluir compra" aria-label="Excluir compra">${ICONS.trash}</button>
        </td>
      </tr>`;
    }).join('');
    const hist = productHistory(p);
    const lotOptions = p.activeLots.map((l) => `<option value="${esc(l.id)}">Compra de ${esc(fmtDate(l.buyDate))}${l.expiry ? ` · vence ${esc(fmtDate(l.expiry))}` : ''} · resta ${esc(fmtStockQty(parseNum(l.qtyLeft), l.unit))}</option>`).join('');
    return `
      <div class="st-prod ${p.status}${open ? ' is-open' : ''}" data-key="${esc(p.key)}">
        <div class="st-head" data-toggle="${esc(p.key)}" role="button" tabindex="0" aria-expanded="${open}" title="${open ? 'Fechar' : 'Abrir: dar baixa, ver compras e histórico'}">
          <div class="st-name">
            <b>${esc(p.name)}</b>
            <small>usou ${esc(fmtStockQty(usedAll, p.unit))} de ${esc(fmtStockQty(bought, p.unit))}${p.expiredQty > 0 ? ` · <span class="neg-txt">${esc(fmtStockQty(p.expiredQty, p.unit))} vencido</span>` : ''}</small>
          </div>
          <div class="st-qty"><strong>${esc(fmtStockQty(p.left, p.unit))}</strong>${pill}</div>
          <span class="chev" aria-hidden="true"></span>
        </div>
        ${p.status !== 'empty' ? `<div class="meter ${p.status}"><i style="width:${pctLeft}%"></i></div>` : ''}
        <div class="st-body" ${open ? '' : 'hidden'}>
          <p class="st-info">${typeof placeTag === 'function' ? placeTag(place) + ' · ' : ''}${esc(brl(p.value))} em estoque · ${p.lots.length} ${p.lots.length === 1 ? 'compra' : 'compras'}</p>
          <div class="st-actions">
            <div class="qty st-use">
              <input class="in num" type="text" inputmode="decimal" placeholder="Quanto usou" data-useqty="${esc(p.key)}" aria-label="Quantidade usada de ${esc(p.name)}" ${p.left > 0 ? '' : 'disabled'} />
              <span class="unit-tag">${esc(p.unit)}</span>
            </div>
            ${p.activeLots.length > 1 ? `<select class="in st-lotsel" data-uselot="${esc(p.key)}" aria-label="De qual compra tirar">
              <option value="">Tirar do que vence antes</option>${lotOptions}
            </select>` : ''}
            <button type="button" class="btn btn-dark" data-use="${esc(p.key)}" ${p.left > 0 ? '' : 'disabled'}>Dar baixa</button>
            <button type="button" class="btn btn-soft" data-rebuy="${esc(p.key)}">Comprei de novo</button>
          </div>
          <div class="table-scroll">
            <table class="data-table lot-table">
              <thead><tr><th class="l">Comprado em</th><th class="l">Validade</th><th>Comprou</th><th>Usou</th><th>Resta</th><th>Pago</th><th></th></tr></thead>
              <tbody>${lots}</tbody>
            </table>
          </div>
          <details class="fold small-fold">
            <summary>Histórico de ${esc(p.name)}</summary>
            ${historyHtml(hist, false)}
          </details>
          ${p.lots.some((l) => !(parseNum(l.qtyLeft) > 0)) ? `<button type="button" class="btn btn-soft st-clean" data-clean="${esc(p.key)}" title="Também apaga o histórico dessas compras">Apagar compras que acabaram</button>` : ''}
        </div>
      </div>`;
  }).join('');
}

function useStockManual(key) {
  const input = document.querySelector(`[data-useqty="${CSS.escape(key)}"]`);
  const amount = parseNum(input && input.value);
  if (!(amount > 0)) { toast('Digite a quantidade usada.', 'error'); if (input) input.focus(); return; }
  const sel = document.querySelector(`[data-uselot="${CSS.escape(key)}"]`);
  const lotId = (sel && sel.value) || pickedLot[key] || null;
  const list = getStock();
  const res = consumeStock(list, key, amount, false, { kind: 'manual' }, lotId);
  setStock(list);
  delete pickedLot[key];
  const unit = key.split('|')[1];
  const name = (list.find((l) => stockKey(l.name, l.unit) === key) || {}).name || '';
  const from = res.taken.length === 1
    ? ` (da compra de ${fmtDate((list.find((l) => l.id === res.taken[0].id) || {}).buyDate)})`
    : res.taken.length > 1 ? ` (de ${res.taken.length} compras)` : '';
  renderStock();
  toast(res.missing > 0.0005
    ? `Baixa de ${fmtStockQty(res.used, unit)} em ${name}${from}. Faltaram ${fmtStockQty(res.missing, unit)} no estoque.`
    : `Baixa de ${fmtStockQty(res.used, unit)} em ${name}${from}.`, res.missing > 0.0005 ? 'error' : 'success');
}

const pickedLot = {};

// ---------------------------------------------------------------- histórico e resumo
/** Linhas do histórico de um produto: compras, usos e o que saiu antes do histórico existir */
function productHistory(p) {
  const rows = [];
  p.lots.forEach((l) => {
    rows.push({ date: l.buyDate, at: l.createdAt || '', kind: 'compra', name: l.name, unit: l.unit, qty: parseNum(l.qtyInitial), value: parseNum(l.price), note: l.note ? `em ${l.note}` : '', lot: l });
    (Array.isArray(l.uses) ? l.uses : []).forEach((u) => rows.push({
      date: u.date, at: u.at || '', kind: u.kind, name: l.name, unit: l.unit, qty: parseNum(u.qty),
      value: parseNum(u.qty) * lotUnitPrice(l), note: u.note || '', lot: l, use: u
    }));
    const un = lotUsage(l).untracked;
    if (un > 0.0005) rows.push({ date: '', at: '', kind: 'antigo', name: l.name, unit: l.unit, qty: un, value: un * lotUnitPrice(l), note: '', lot: l });
  });
  return rows.sort((a, b) => String(b.date || '0').localeCompare(String(a.date || '0')) || String(b.at).localeCompare(String(a.at)));
}

function historyHtml(rows, showName) {
  if (!rows.length) return '<p class="help">Nada registrado ainda.</p>';
  return `<ul class="hist">${rows.map((r) => {
    const isIn = r.kind === 'compra' || (r.kind === 'ajuste' && r.qty < 0);
    const label = r.kind === 'compra' ? 'Compra' : r.kind === 'antigo' ? 'Usado antes do histórico' : USE_KINDS[r.kind] || 'Baixa';
    const lotTxt = r.kind === 'compra' ? '' : `da compra de ${fmtDate(r.lot.buyDate)}`;
    const undo = r.use && (r.kind === 'manual' || r.kind === 'ajuste')
      ? `<button type="button" class="linkish" data-undouse="${esc(r.lot.id)}|${esc(r.use.id)}">desfazer</button>` : '';
    return `<li class="h-${r.kind}">
      <span class="h-date">${r.date ? esc(fmtDate(r.date)) : '—'}</span>
      <span class="h-what"><b>${esc(label)}</b>${showName ? ` · ${esc(r.name)}` : ''}<small>${esc([lotTxt, r.note].filter(Boolean).join(' · '))} ${undo}</small></span>
      <span class="h-qty ${isIn ? 'pos' : 'neg'}">${isIn ? '+' : '−'}${esc(fmtStockQty(Math.abs(r.qty), r.unit))}<small>${esc(brl(Math.abs(r.value)))}</small></span>
    </li>`;
  }).join('')}</ul>`;
}

function renderStockSummary(all) {
  const sel = $('stSumPeriod');
  const months = new Set();
  all.forEach((p) => p.lots.forEach((l) => {
    if (l.buyDate) months.add(monthOf(l.buyDate));
    (l.uses || []).forEach((u) => u.date && months.add(monthOf(u.date)));
  }));
  const cur = sel.value || 'all';
  sel.innerHTML = '<option value="all">Desde o início</option>'
    + [...months].sort().reverse().map((m) => `<option value="${m}">${esc(monthLabel(m))}</option>`).join('');
  sel.value = [...sel.options].some((o) => o.value === cur) ? cur : 'all';
  const per = sel.value;
  const inPer = (date) => per === 'all' || monthOf(date) === per;

  const rows = all.map((p) => {
    let bought = 0; let boughtValue = 0; let used = 0; let usedValue = 0; let untracked = 0;
    p.lots.forEach((l) => {
      const up = lotUnitPrice(l);
      if (inPer(l.buyDate)) { bought += parseNum(l.qtyInitial); boughtValue += parseNum(l.price); }
      (l.uses || []).forEach((u) => { if (inPer(u.date)) { used += parseNum(u.qty); usedValue += parseNum(u.qty) * up; } });
      if (per === 'all') { const un = lotUsage(l).untracked; untracked += un; used += un; usedValue += un * up; }
    });
    return { p, bought, boughtValue, used, usedValue, untracked };
  }).filter((r) => r.bought > 0 || Math.abs(r.used) > 0.0005)
    .sort((a, b) => b.usedValue - a.usedValue || a.p.name.localeCompare(b.p.name, 'pt-BR'));

  const box = $('stSummary');
  if (!rows.length) { box.innerHTML = '<div class="empty">Nenhuma compra ou baixa neste período.</div>'; return; }
  const tot = rows.reduce((s, r) => ({ b: s.b + r.boughtValue, u: s.u + r.usedValue }), { b: 0, u: 0 });
  const anyUntracked = rows.some((r) => r.untracked > 0.0005);
  box.innerHTML = `
    <div class="sum-kpis">
      <div><span>Comprado</span><b>${esc(brl(tot.b))}</b></div>
      <div><span>Usado</span><b>${esc(brl(tot.u))}</b></div>
      ${per === 'all' ? `<div><span>Ainda tem</span><b>${esc(brl(all.reduce((s, p) => s + p.value, 0)))}</b></div>` : ''}
    </div>
    <div class="table-scroll"><table class="data-table">
      <thead><tr><th class="l">Produto</th><th>Comprou</th><th>Usou</th>${per === 'all' ? '<th>Resta</th>' : ''}<th>Valor comprado</th><th>Valor usado</th><th class="l uso-col">Uso</th></tr></thead>
      <tbody>${rows.map((r) => {
        const pct = r.bought > 0 ? Math.min(100, (r.used / r.bought) * 100) : 0;
        return `<tr>
          <td class="l"><b>${esc(r.p.name)}</b>${r.untracked > 0.0005 ? `<small>${esc(fmtStockQty(r.untracked, r.p.unit))} usado antes do histórico</small>` : ''}</td>
          <td class="nowrap">${r.bought ? esc(fmtStockQty(r.bought, r.p.unit)) : '—'}</td>
          <td class="nowrap">${Math.abs(r.used) > 0.0005 ? esc(fmtStockQty(r.used, r.p.unit)) : '—'}</td>
          ${per === 'all' ? `<td class="nowrap"><b>${esc(fmtStockQty(r.p.left, r.p.unit))}</b></td>` : ''}
          <td class="nowrap">${r.boughtValue ? esc(brl(r.boughtValue)) : '—'}</td>
          <td class="nowrap">${Math.abs(r.usedValue) > 0.004 ? esc(brl(r.usedValue)) : '—'}</td>
          <td class="l uso-col">${r.bought ? `<div class="bar good"><i style="width:${pct}%"></i></div><small>${Math.round(pct)}% usado</small>` : ''}</td>
        </tr>`;
      }).join('')}</tbody>
    </table></div>
    ${anyUntracked && per === 'all' ? '<p class="help">"Usado antes do histórico" são baixas feitas antes desta versão: o sistema sabe quanto saiu, mas não a data. Daqui para frente cada baixa fica registrada.</p>' : ''}
    ${per !== 'all' ? '<p class="help">No mês escolhido só entram as baixas com data. As baixas antigas, sem data, aparecem em "Desde o início".</p>' : ''}`;
}

function renderStockHistory(all) {
  const q = $('stHistSearch').value.trim().toLowerCase();
  const rows = all.filter((p) => !q || p.name.toLowerCase().includes(q)).flatMap(productHistory)
    .sort((a, b) => String(b.date || '0').localeCompare(String(a.date || '0')) || String(b.at).localeCompare(String(a.at)));
  const box = $('stHistory');
  const limit = Number(box.dataset.limit || 30);
  box.innerHTML = historyHtml(rows.slice(0, limit), true)
    + (rows.length > limit ? `<button type="button" class="btn btn-soft st-more" data-more="1">Mostrar mais (${rows.length - limit})</button>` : '');
}

function undoUse(lotId, useId) {
  const list = getStock();
  const lot = list.find((l) => l.id === lotId);
  const u = lot && (lot.uses || []).find((x) => x.id === useId);
  if (!u) return;
  if (!confirm(`Desfazer a baixa de ${fmtStockQty(Math.abs(parseNum(u.qty)), lot.unit)} de ${lot.name} (${fmtDate(u.date)})?`)) return;
  lot.qtyLeft = Math.round(Math.min(parseNum(lot.qtyInitial), Math.max(0, parseNum(lot.qtyLeft) + parseNum(u.qty))) * 1000) / 1000;
  lot.uses = lot.uses.filter((x) => x.id !== useId);
  setStock(list);
  renderStock();
  toast('Baixa desfeita: a quantidade voltou para o estoque.');
}

function onStockClick(e) {
  const t = e.target.closest('button, [data-toggle]');
  if (!t) return;
  if (t.dataset.use) { useStockManual(t.dataset.use); return; }
  if (t.dataset.undouse) { const [lid, uid] = t.dataset.undouse.split('|'); undoUse(lid, uid); return; }
  if (t.dataset.editlot) { startEditLot(t.dataset.editlot); return; }
  if (t.dataset.picklot) {
    const key = t.dataset.key;
    const sel = document.querySelector(`[data-uselot="${CSS.escape(key)}"]`);
    if (sel) sel.value = t.dataset.picklot; else pickedLot[key] = t.dataset.picklot;
    const input = document.querySelector(`[data-useqty="${CSS.escape(key)}"]`);
    if (input) {
      input.scrollIntoView({ behavior: 'smooth', block: 'center' });
      input.focus({ preventScroll: true });
      input.classList.remove('pulse'); void input.offsetWidth; input.classList.add('pulse');
    }
    const lot = getStock().find((l) => l.id === t.dataset.picklot);
    if (lot) toast(`Digite quanto usou: a baixa sai da compra de ${fmtDate(lot.buyDate)}.`);
    return;
  }
  if (t.dataset.toggle) {
    const k = t.dataset.toggle;
    if (openProducts.has(k)) openProducts.delete(k); else openProducts.add(k);
    renderStock();
    return;
  }
  if (t.dataset.rebuy) {
    const p = stockProducts().find((x) => x.key === t.dataset.rebuy);
    if (!p) return;
    const last = p.lots.slice().sort((a, b) => String(b.buyDate).localeCompare(String(a.buyDate)))[0];
    $('stName').value = p.name;
    if (last) {
      $('stPackQty').value = numToInput(parseNum(last.packQty) || parseNum(last.qtyInitial));
      $('stUnit').value = last.packUnit || last.unit;
      $('stPackPrice').value = last.packs ? moneyToInput(parseNum(last.price) / parseNum(last.packs)) : moneyToInput(parseNum(last.price));
    }
    openPurchaseForm();
    $('stPacks').value = '1';
    if (last && last.storage) { $('stStorage').value = last.storage; stStorageTouched = true; }
    suggestPurchaseStorage();
    $('stBuyDate').value = todayISO();
    $('stExpiry').value = '';
    updatePurchasePreview();
    $('stExpiry').focus();
    $('stName').scrollIntoView({ behavior: 'smooth', block: 'center' });
    toast('Confira a validade da nova compra e registre.');
    return;
  }
  if (t.dataset.dellot) {
    const list = getStock();
    const lot = list.find((l) => l.id === t.dataset.dellot);
    if (!lot) return;
    if (!confirm(`Excluir a compra de ${lot.name} feita em ${fmtDate(lot.buyDate)}? Isso tira ${fmtStockQty(parseNum(lot.qtyLeft), lot.unit)} do estoque e apaga o histórico dela. Se só quer corrigir algum dado, use Editar.`)) return;
    if (editingLotId === lot.id) cancelEditLot();
    setStock(list.filter((l) => l.id !== lot.id));
    renderStock();
    toast('Compra excluída do estoque.');
    return;
  }
  if (t.dataset.clean) {
    const k = t.dataset.clean;
    if (!confirm('Apagar as compras que já acabaram? O histórico delas também some (o resumo "Comprado × usado" deixa de contar essas compras).')) return;
    setStock(getStock().filter((l) => !(stockKey(l.name, l.unit) === k && !(parseNum(l.qtyLeft) > 0))));
    renderStock();
    toast('Compras já usadas apagadas.');
  }
}

// ---------------------------------------------------------------- eventos
document.addEventListener('DOMContentLoaded', () => {
  if (!$('viewStock')) return;
  $('stBuyDate').value = todayISO();
  $('stAdd').addEventListener('click', addPurchase);
  ['stPacks', 'stPackQty', 'stPackPrice', 'stExpiry', 'stUnit'].forEach((id) => $(id).addEventListener('input', updatePurchasePreview));
  $('stName').addEventListener('change', fillPurchaseFromKnown);
  $('stName').addEventListener('input', suggestPurchaseStorage);
  $('stStorage').addEventListener('change', () => { stStorageTouched = true; suggestPurchaseStorage(); });
  document.querySelector('#viewStock .mov-form').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); addPurchase(); }
  });
  $('stockList').addEventListener('click', onStockClick);
  $('stockList').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.dataset.useqty) { e.preventDefault(); useStockManual(e.target.dataset.useqty); }
  });
  $('stSearch').addEventListener('input', renderStock);
  $('stCancelEdit').addEventListener('click', () => { cancelEditLot(); closePurchaseForm(); });
  $('stOpenForm').addEventListener('click', () => { openPurchaseForm(); $('stName').focus(); });
  $('stCloseForm').addEventListener('click', closePurchaseForm);
  $('stockList').addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.dataset && e.target.dataset.toggle) { e.preventDefault(); e.target.click(); }
  });
  ['stPacks', 'stPackQty', 'stUnit'].forEach((id) => $(id).addEventListener('input', updateLeftField));
  $('stLeft').addEventListener('input', () => { stLeftTouched = true; });
  $('stSumPeriod').addEventListener('change', () => renderStockSummary(stockProducts()));
  $('stHistSearch').addEventListener('input', () => { $('stHistory').dataset.limit = '30'; renderStockHistory(stockProducts()); });
  $('stHistory').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.more) { $('stHistory').dataset.limit = String(Number($('stHistory').dataset.limit || 30) + 30); renderStockHistory(stockProducts()); }
    if (b.dataset.undouse) { const [lid, uid] = b.dataset.undouse.split('|'); undoUse(lid, uid); }
  });
  $('stFilter').addEventListener('click', (e) => {
    const c = e.target.closest('.chip');
    if (c) { stockFilter = c.dataset.f; renderStock(); }
  });
  renderStockBadge();
});
