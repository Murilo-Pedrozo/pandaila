'use strict';

/* ==========================================================================
   VENDAS E LUCRO
   Usa as receitas salvas na aba de Precificação.

   Tipos de lançamento:
     Venda     -> quantidade × preço − desconto = faturamento
                  custo = quantidade × custo por unidade da receita (no dia do lançamento)
     Perda     -> doce que não foi vendido: entra como prejuízo pelo custo
     Produção  -> só controla o estoque (feitos − vendidos − perdidos)
     Despesa   -> gastos fora das receitas (entrega, taxa de app, anúncio)

   Lucro do período = Faturamento − custo dos vendidos − custo das perdas − despesas
   Margem           = Lucro ÷ Faturamento
   ========================================================================== */

const MOV_KINDS = {
  venda: { label: 'Venda', cls: 'k-venda' },
  perda: { label: 'Perda', cls: 'k-perda' },
  producao: { label: 'Produção', cls: 'k-prod' },
  despesa: { label: 'Despesa', cls: 'k-desp' }
};

const LOSS_REASONS = ['Derreteu / estragou', 'Caiu / quebrou', 'Passou da validade', 'Degustação / brinde', 'Consumo próprio', 'Outro'];
const PAYMENTS = ['Pix', 'Dinheiro', 'Cartão de débito', 'Cartão de crédito', 'Fiado', 'Outro'];

const MOV_HELP = {
  venda: 'O custo é calculado pela receita salva (ingredientes + custos adicionais) no dia do lançamento.',
  perda: 'Doce que não foi vendido: derreteu, caiu, venceu ou foi dado. Entra como prejuízo pelo custo dele.',
  producao: 'Opcional. Serve para controlar o estoque: feitos − vendidos − perdidos.',
  despesa: 'Use para gastos que NÃO estão nas receitas: entrega, taxa de app, anúncio. Não lance ingredientes nem a conta de luz aqui se eles já estão na receita, senão o custo conta duas vezes.'
};

let movKind = 'venda';
let salesPeriod = null;   // 'AAAA-MM' ou 'all'
let pendingLot = null;    // perda lançada a partir de um lote de doces prontos
let expiryTouched = false;
let storageTouched = false;
let flashId = null;

// ---------------------------------------------------------------- dados
function getMovements() {
  const list = readJSON(KEYS.movements, []);
  return Array.isArray(list) ? list : [];
}

function setMovements(list) {
  return writeJSON(KEYS.movements, list);
}

function todayISO() {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 10);
}

const monthOf = (date) => String(date || '').slice(0, 7);

function addDays(iso, n) {
  const [y, m, d] = String(iso).split('-').map(Number);
  if (!y) return '';
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return dt.toISOString().slice(0, 10);
}

function monthLabel(ym) {
  const [y, m] = ym.split('-').map(Number);
  if (!y || !m) return ym;
  return capitalize(new Date(y, m - 1, 1).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' }));
}

function fmtDate(iso) {
  const [y, m, d] = String(iso).split('-');
  return d && m && y ? `${d}/${m}/${y.slice(2)}` : String(iso);
}

/** Receitas salvas com custo e preço atuais */
function savedRecipeInfo() {
  return getRecipes()
    .map((raw) => {
      const r = normalizeRecipe(raw);
      const c = compute(r);
      return {
        id: raw.id, name: r.name || 'Sem nome', label: productLabel(r), unitCost: c.unitCost, price: c.price,
        shelfDays: parseNum(r.shelfDays), storage: r.storage, storageNote: r.storageNote
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
}

// ---------------------------------------------------------------- cálculos
function movGross(m) { return m.kind === 'venda' ? parseNum(m.qty) * parseNum(m.unitPrice) : 0; }
function movNet(m) { return m.kind === 'venda' ? movGross(m) - parseNum(m.discount) : 0; }
function movCost(m) {
  if (m.kind === 'venda' || m.kind === 'perda') return parseNum(m.qty) * parseNum(m.unitCost);
  if (m.kind === 'despesa') return parseNum(m.amount);
  return 0;
}
/** Efeito do lançamento no lucro */
function movProfit(m) {
  if (m.kind === 'venda') return movNet(m) - movCost(m);
  if (m.kind === 'perda' || m.kind === 'despesa') return -movCost(m);
  return 0;
}

function summarize(list) {
  const s = {
    gross: 0, discount: 0, net: 0, salesCount: 0,
    sold: 0, lost: 0, produced: 0,
    costSold: 0, costLost: 0, expenses: 0
  };
  list.forEach((m) => {
    const q = parseNum(m.qty);
    if (m.kind === 'venda') {
      s.gross += movGross(m);
      s.discount += parseNum(m.discount);
      s.net += movNet(m);
      s.sold += q;
      s.costSold += movCost(m);
      s.salesCount++;
    } else if (m.kind === 'perda') {
      s.lost += q;
      s.costLost += movCost(m);
    } else if (m.kind === 'producao') {
      s.produced += q;
    } else if (m.kind === 'despesa') {
      s.expenses += movCost(m);
    }
  });
  s.profit = s.net - s.costSold - s.costLost - s.expenses;
  s.margin = s.net > 0 ? (s.profit / s.net) * 100 : 0;
  s.lossRate = s.sold + s.lost > 0 ? (s.lost / (s.sold + s.lost)) * 100 : 0;
  s.avgTicket = s.salesCount > 0 ? s.net / s.salesCount : 0;
  return s;
}

function inPeriod(m) {
  return salesPeriod === 'all' || monthOf(m.date) === salesPeriod;
}

// ---------------------------------------------------------------- formulário
function fillSelect(el, items, selected) {
  el.innerHTML = items.map((it) => {
    const v = typeof it === 'string' ? it : it.value;
    const t = typeof it === 'string' ? it : it.text;
    return `<option value="${esc(v)}"${v === selected ? ' selected' : ''}>${esc(t)}</option>`;
  }).join('');
}

function renderRecipeSelect() {
  const sel = $('movRecipe');
  const current = sel.value;
  const recipes = savedRecipeInfo();
  if (!recipes.length) {
    sel.innerHTML = '<option value="">Salve uma receita primeiro</option>';
    sel.disabled = true;
    return;
  }
  sel.disabled = false;
  fillSelect(sel, recipes.map((r) => ({ value: r.id, text: r.name })),
    recipes.some((r) => r.id === current) ? current : recipes[0].id);
}

function selectedRecipe() {
  const id = $('movRecipe').value;
  return savedRecipeInfo().find((r) => r.id === id) || null;
}

function applyKind() {
  document.querySelectorAll('.mov-form [data-kinds]').forEach((el) => {
    el.hidden = !el.dataset.kinds.split(' ').includes(movKind);
  });
  setText('movHelp', MOV_HELP[movKind]);
  const btnText = { venda: 'Lançar venda', perda: 'Lançar perda', producao: 'Lançar produção', despesa: 'Lançar despesa' };
  setText('btnAddMov', btnText[movKind]);
  if (movKind !== 'perda' && movKind !== 'venda') pendingLot = null;
  autoProductionFields();
  renderLotTag();
  updatePreview();
}

/** Produção: validade = data + dias da receita; local = o da receita (até a pessoa mudar) */
function autoProductionFields() {
  if (movKind !== 'producao') return;
  const r = selectedRecipe();
  if (!expiryTouched) {
    $('movExpiry').value = r && r.shelfDays > 0 ? addDays($('movDate').value || todayISO(), r.shelfDays) : '';
  }
  if (!storageTouched) $('movStorage').value = r && r.storage ? r.storage : '';
}

function renderLotTag() {
  const el = $('movLotTag');
  const r = selectedRecipe();
  if (!pendingLot || movKind !== 'perda' || !r || r.id !== pendingLot.recipeId) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  el.innerHTML = `Saindo do lote feito em <b>${esc(fmtDate(pendingLot.date))}</b>${pendingLot.expiry ? ` (validade ${esc(fmtDate(pendingLot.expiry))})` : ''} <button type="button" class="linkish" id="clearLot">tirar</button>`;
}

/** Abre o formulário de Vendas já preenchido (usado pelos botões do estoque) */
function prefillMovement(kind, recipeId, opts = {}) {
  showView('sales');
  const radio = document.querySelector(`input[name="movKind"][value="${kind}"]`);
  if (radio) radio.checked = true;
  movKind = kind;
  if (recipeId && [...$('movRecipe').options].some((o) => o.value === recipeId)) {
    $('movRecipe').value = recipeId;
    const r = selectedRecipe();
    if (r && kind === 'venda') $('movPrice').value = moneyToInput(r.price);
  }
  pendingLot = opts.lot || null;
  expiryTouched = false;
  storageTouched = false;
  $('movDate').value = todayISO();
  $('movQty').value = opts.qty ? String(opts.qty).replace('.', ',') : '';
  if (opts.reason) $('movReason').value = opts.reason;
  applyKind();
  const card = $('movCard');
  card.scrollIntoView({ behavior: 'smooth', block: 'start' });
  card.classList.remove('pulse'); void card.offsetWidth; card.classList.add('pulse');
  setTimeout(() => $('movQty').focus({ preventScroll: true }), 350);
}

/** Monta o lançamento a partir do formulário (sem salvar) */
function readForm() {
  const r = selectedRecipe();
  const qtyVal = Math.max(0, parseNum($('movQty').value));
  const price = Math.max(0, parseNum($('movPrice').value));
  const discInput = Math.max(0, parseNum($('movDiscount').value));
  const gross = qtyVal * price;
  const discount = $('movDiscountMode').value === 'pct'
    ? gross * Math.min(discInput, 100) / 100
    : Math.min(discInput, gross);

  return {
    kind: movKind,
    date: $('movDate').value || todayISO(),
    recipeId: r ? r.id : null,
    recipeName: r ? r.name : '',
    label: r ? r.label : '',
    qty: movKind === 'despesa' ? 0 : qtyVal,
    unitPrice: movKind === 'venda' ? price : 0,
    discount: movKind === 'venda' ? Math.round(discount * 100) / 100 : 0,
    unitCost: r && (movKind === 'venda' || movKind === 'perda') ? r.unitCost : 0,
    payment: movKind === 'venda' ? $('movPayment').value : '',
    reason: movKind === 'perda' ? $('movReason').value : '',
    desc: movKind === 'despesa' ? $('movDesc').value.trim() : '',
    amount: movKind === 'despesa' ? Math.max(0, parseNum($('movAmount').value)) : 0,
    note: $('movNote').value.trim(),
    expiry: movKind === 'producao' ? $('movExpiry').value : '',
    storage: movKind === 'producao' ? $('movStorage').value : '',
    lotId: movKind === 'perda' && pendingLot && r && pendingLot.recipeId === r.id ? pendingLot.id : ''
  };
}

/** Texto do que tem pronto para vender (só para receitas em que você lança produção) */
function availabilityText(m) {
  if (typeof availableFor !== 'function') return { txt: '', warn: false };
  const a = availableFor(m.recipeId);
  if (!a) return { txt: '', warn: false };
  if (m.kind === 'venda') {
    if (m.qty > a.valid + 0.0005) {
      return { txt: a.valid > 0 ? ` · atenção: só tem ${qty(a.valid)} prontos dentro da validade` : ' · atenção: não tem nenhum pronto dentro da validade (lance a produção)', warn: true };
    }
    return { txt: ` · prontos: ${qty(a.valid)} un.${m.qty > 0 ? `, sobram ${qty(a.valid - m.qty)}` : ''}`, warn: false };
  }
  if (m.kind === 'perda') return { txt: ` · prontos: ${qty(a.left)} un.`, warn: false };
  return { txt: ` · já tem ${qty(a.left)} prontos`, warn: false };
}

function updatePreview() {
  const el = $('movPreview');
  const m = readForm();
  el.classList.remove('warn');

  if (movKind === 'despesa') {
    el.textContent = m.amount > 0 ? `Saída de ${brl(m.amount)}` : '';
    return;
  }
  if (!m.recipeId) {
    el.textContent = 'Primeiro salve uma receita na aba Precificação.';
    el.classList.add('warn');
    return;
  }
  if (movKind === 'producao') {
    let txt = m.qty > 0 ? `+${qty(m.qty)} ${m.label} feitos` : `Custo atual: ${brl(selectedRecipe().unitCost)} por ${m.label}`;
    if (m.expiry) txt += ` · validade ${fmtDate(m.expiry)}`;
    if (m.storage && typeof PLACES !== 'undefined') txt += ` · guardar: ${PLACES[m.storage].label.toLowerCase()}`;
    txt += availabilityText(m).txt;
    if (m.qty > 0 && $('movStockOut') && $('movStockOut').checked && typeof recipeStockNeeds === 'function') {
      const needs = recipeStockNeeds(m.recipeId, m.qty);
      if (needs.length) {
        txt += ` · sai do estoque: ${needs.map((n) => `${n.name} ${fmtStockQty(n.amount, n.unit)}${n.amount > n.have + 0.0005 ? ' (falta no estoque)' : ''}`).join(', ')}`;
        if (needs.some((n) => n.amount > n.have + 0.0005)) el.classList.add('warn');
      } else {
        txt += ' · nenhum ingrediente desta receita está no estoque';
      }
    }
    el.textContent = txt;
    return;
  }
  if (movKind === 'perda') {
    el.textContent = (m.qty > 0
      ? `${qty(m.qty)} × ${brl(m.unitCost)} de custo = prejuízo de ${brl(movCost(m))}`
      : `Custo atual: ${brl(m.unitCost)} por ${m.label}`) + availabilityText(m).txt;
    el.classList.toggle('warn', m.qty > 0);
    return;
  }
  // Venda
  const av = availabilityText(m);
  if (!(m.qty > 0)) {
    el.textContent = `Custo: ${brl(m.unitCost)} por ${m.label} · preço sugerido: ${brl(selectedRecipe().price)}${av.txt}`;
    return;
  }
  const profit = movProfit(m);
  const parts = [`${qty(m.qty)} × ${brl(m.unitPrice)}`];
  if (m.discount > 0) parts.push(`− ${brl(m.discount)} de desconto`);
  el.textContent = `${parts.join(' ')} = ${brl(movNet(m))} · custo ${brl(movCost(m))} · ${profit >= 0 ? 'lucro' : 'prejuízo'} ${brl(Math.abs(profit))}${av.txt}`;
  el.classList.toggle('warn', profit < 0 || av.warn);
}

function addMovement() {
  const m = readForm();

  if (movKind === 'despesa') {
    if (!(m.amount > 0)) { toast('Informe o valor da despesa.', 'error'); $('movAmount').focus(); return; }
    if (!m.desc) { toast('Escreva uma descrição para a despesa.', 'error'); $('movDesc').focus(); return; }
  } else {
    if (!m.recipeId) { toast('Salve uma receita na aba Precificação primeiro.', 'error'); return; }
    if (!(m.qty > 0)) { toast('Informe a quantidade.', 'error'); $('movQty').focus(); return; }
    if (movKind === 'producao' && m.expiry && m.expiry < m.date) {
      toast('A validade está antes da data da produção. Confira as datas.', 'error');
      $('movExpiry').focus();
      return;
    }
    if (movKind === 'venda' && !(m.unitPrice > 0)) {
      toast('Informe o preço. Se foi dado de graça, lance como Perda (brinde).', 'error');
      $('movPrice').focus();
      return;
    }
  }

  const entry = { id: newId(), createdAt: new Date().toISOString(), ...m };
  ['expiry', 'storage', 'lotId'].forEach((k) => { if (!entry[k]) delete entry[k]; });
  let stockMsg = '';
  let stockShort = [];
  if (movKind === 'producao' && $('movStockOut') && $('movStockOut').checked && typeof stockOutForProduction === 'function') {
    const out = stockOutForProduction(m.recipeId, m.qty, entry.id, `Produção de ${qty(m.qty)} ${m.recipeName}`);
    entry.stockOut = out.items;               // guardado para devolver ao estoque se a produção for excluída
    stockShort = out.short;
    if (out.items.length) stockMsg = ` Baixa de ${out.items.length} ${out.items.length === 1 ? 'ingrediente' : 'ingredientes'} no estoque.`;
  }
  const list = getMovements();
  list.push(entry);
  if (!setMovements(list)) return;

  // Limpa os campos que mudam a cada lançamento
  ['movQty', 'movDiscount', 'movNote', 'movDesc', 'movAmount'].forEach((id) => { $(id).value = ''; });
  pendingLot = null;
  expiryTouched = false;
  storageTouched = false;
  flashId = entry.id;
  autoProductionFields();
  renderLotTag();
  if (monthOf(entry.date) !== salesPeriod && salesPeriod !== 'all') salesPeriod = monthOf(entry.date);
  renderSales();

  const msg = {
    venda: `Venda lançada: ${brl(movNet(entry))}`,
    perda: `Perda lançada: ${qty(entry.qty)} un.`,
    producao: `Produção lançada: ${qty(entry.qty)} un.`,
    despesa: `Despesa lançada: ${brl(entry.amount)}`
  };
  toast(msg[movKind] + stockMsg);
  if (stockShort.length) setTimeout(() => toast(`Estoque insuficiente: ${stockShort.join(', ')}.`, 'error'), 400);
  if (typeof renderStockBadge === 'function') renderStockBadge();
  (movKind === 'despesa' ? $('movDesc') : $('movQty')).focus();
}

function deleteMovement(id) {
  const list = getMovements();
  const m = list.find((x) => x.id === id);
  if (!m) return;
  const what = m.kind === 'despesa' ? m.desc : `${qty(m.qty)} × ${m.recipeName}`;
  if (!confirm(`Excluir este lançamento (${MOV_KINDS[m.kind].label}: ${what})?`)) return;
  setMovements(list.filter((x) => x.id !== id));
  let back = '';
  if (Array.isArray(m.stockOut) && m.stockOut.length && typeof restoreStock === 'function') {
    restoreStock(m.stockOut, m.id);
    back = ' Os ingredientes voltaram para o estoque.';
    renderStockBadge();
  }
  renderSales();
  toast('Lançamento excluído.' + back);
}

// ---------------------------------------------------------------- telas
function renderPeriodSelect() {
  const months = new Set(getMovements().map((m) => monthOf(m.date)).filter(Boolean));
  months.add(monthOf(todayISO()));
  const sorted = [...months].sort().reverse();
  if (!salesPeriod) salesPeriod = monthOf(todayISO());
  if (salesPeriod !== 'all' && !months.has(salesPeriod)) salesPeriod = sorted[0];
  fillSelect($('salesPeriod'),
    [...sorted.map((ym) => ({ value: ym, text: monthLabel(ym) })), { value: 'all', text: 'Todo o período' }],
    salesPeriod);
}

function renderKpis(s, periodName) {
  countTo('kNet', s.net, brl);
  setText('kNetSub', s.discount > 0
    ? `bruto ${brl(s.gross)} · descontos −${brl(s.discount)}`
    : `${s.salesCount} ${s.salesCount === 1 ? 'venda' : 'vendas'}`);

  const loss = s.profit < -0.004;
  setText('kProfitLabel', loss ? 'Prejuízo' : 'Lucro');
  countTo('kProfit', Math.abs(s.profit), brl);
  setText('kProfitSub', s.net > 0 ? `margem de ${pct(s.margin)}` : 'sem vendas no período');
  $('kProfitCard').classList.toggle('good', !loss && s.profit > 0);
  $('kProfitCard').classList.toggle('bad', loss);

  setText('kSold', `${qty(s.sold)} un.`);
  setText('kSoldSub', s.salesCount ? `ticket médio ${brl(s.avgTicket)}` : '—');
  setText('kLost', `${qty(s.lost)} un.`);
  setText('kLostSub', s.lost > 0 ? `${brl(s.costLost)} perdidos · ${pct(s.lossRate)} do total` : 'nenhuma perda');
  countTo('kExp', s.expenses, brl);

  const banner = $('salesStatus');
  banner.className = 'status-banner';
  if (!s.salesCount && !s.lost && !s.expenses) {
    banner.textContent = `Nenhum lançamento em ${periodName}. Use o formulário abaixo para lançar vendas, perdas e produção.`;
  } else if (loss) {
    banner.classList.add('bad');
    banner.textContent = `Atenção: ${periodName} está no PREJUÍZO de ${brl(Math.abs(s.profit))}. `
      + (s.costLost > s.net * 0.15 ? 'As perdas estão altas, tente produzir mais perto do que vende. ' : '')
      + (s.discount > s.gross * 0.15 ? 'Os descontos estão pesando. ' : '')
      + 'Revise os preços na aba Precificação.';
  } else {
    banner.classList.add('good');
    banner.textContent = `${capitalize(periodName)} está no LUCRO: sobraram ${brl(s.profit)} depois de pagar ingredientes, custos, perdas e despesas (margem de ${pct(s.margin)}).`;
  }
}

function renderByRecipe(periodList, allList) {
  const groups = new Map();
  const keyOf = (m) => m.recipeId || m.recipeName;
  periodList.filter((m) => m.kind !== 'despesa').forEach((m) => {
    const k = keyOf(m);
    if (!groups.has(k)) groups.set(k, { name: m.recipeName, items: [] });
    groups.get(k).items.push(m);
  });

  const body = $('byRecipeBody');
  if (!groups.size) {
    body.innerHTML = '<tr><td colspan="8" class="empty-row">Nenhuma venda, perda ou produção no período.</td></tr>';
    return;
  }

  const rows = [...groups.entries()].map(([k, g]) => {
    const s = summarize(g.items);
    const all = summarize(allList.filter((m) => keyOf(m) === k));
    const stock = all.produced > 0 ? all.produced - all.sold - all.lost : null;
    return { name: g.name, s, stock };
  }).sort((a, b) => b.s.net - a.s.net);

  body.innerHTML = rows.map(({ name, s, stock }) => {
    const profit = s.net - s.costSold - s.costLost;
    const margin = s.net > 0 ? (profit / s.net) * 100 : 0;
    return `
      <tr>
        <td class="l"><b>${esc(name)}</b></td>
        <td>${s.produced ? qty(s.produced) : '—'}</td>
        <td>${qty(s.sold)}</td>
        <td>${s.lost ? qty(s.lost) : '—'}</td>
        <td class="${stock !== null && stock < 0 ? 'neg' : ''}">${stock === null ? '—' : qty(stock)}</td>
        <td>${brl(s.net)}</td>
        <td class="${profit < -0.004 ? 'neg' : 'pos'}">${brl(profit)}</td>
        <td>${s.net > 0 ? pct(margin) : '—'}</td>
      </tr>`;
  }).join('');
}

function movDescription(m) {
  if (m.kind === 'despesa') return esc(m.desc);
  const extra = [];
  if (m.kind === 'venda') {
    extra.push(`${brl(m.unitPrice)} cada`);
    if (parseNum(m.discount) > 0) extra.push(`desconto ${brl(m.discount)}`);
    if (m.payment) extra.push(m.payment);
  }
  if (m.kind === 'perda' && m.reason) extra.push(m.reason);
  if (m.kind === 'producao') {
    if (m.expiry) extra.push(`validade ${fmtDate(m.expiry)}`);
    if (m.storage && typeof PLACES !== 'undefined') extra.push(PLACES[m.storage].label);
  }
  if (m.note) extra.push(m.note);
  return `<b>${esc(m.recipeName)}</b>${extra.length ? `<small>${esc(extra.join(' · '))}</small>` : ''}`;
}

function renderMovList(periodList) {
  const body = $('movBody');
  if (!periodList.length) {
    body.innerHTML = '<tr><td colspan="7" class="empty-row">Nenhum lançamento no período.</td></tr>';
    return;
  }
  const sorted = [...periodList].sort((a, b) =>
    String(b.date).localeCompare(String(a.date)) || String(b.createdAt).localeCompare(String(a.createdAt)));

  body.innerHTML = sorted.map((m) => {
    const k = MOV_KINDS[m.kind] || MOV_KINDS.venda;
    let value = '—';
    if (m.kind === 'venda') value = brl(movNet(m));
    if (m.kind === 'perda' || m.kind === 'despesa') value = `−${brl(movCost(m))}`;
    const p = movProfit(m);
    const profitCell = m.kind === 'producao' ? '—' : brl(p);
    return `
      <tr data-id="${esc(m.id)}" class="${m.id === flashId ? 'flash' : ''}">
        <td class="l nowrap">${fmtDate(m.date)}</td>
        <td class="l"><span class="kind ${k.cls}">${k.label}</span></td>
        <td class="l item">${movDescription(m)}</td>
        <td>${m.kind === 'despesa' ? '—' : qty(m.qty)}</td>
        <td class="nowrap">${value}</td>
        <td class="nowrap ${m.kind === 'producao' ? '' : p < -0.004 ? 'neg' : 'pos'}">${profitCell}</td>
        <td><button type="button" class="icon-btn" data-del="${esc(m.id)}" title="Excluir" aria-label="Excluir lançamento">${ICONS.trash}</button></td>
      </tr>`;
  }).join('');
}

function renderSales() {
  if (!$('viewSales')) return;
  renderPeriodSelect();
  renderRecipeSelect();

  const all = getMovements();
  const periodList = all.filter(inPeriod);
  const periodName = salesPeriod === 'all' ? 'todo o período' : monthLabel(salesPeriod).toLowerCase();

  renderKpis(summarize(periodList), periodName);
  renderByRecipe(periodList, all);
  renderMovList(periodList);
  renderReport(periodList, periodName);
  flashId = null;
  updatePreview();
}

// ---------------------------------------------------------------- relatório de vendas e perdas
function moneyShort(n) {
  const a = Math.abs(n);
  if (a >= 1000) return `R$ ${(n / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mil`;
  return `R$ ${Math.round(n).toLocaleString('pt-BR')}`;
}

function renderReport(list, periodName) {
  // ---- gráfico: faturamento e perdas por dia (ou por mês, em "todo o período")
  const box = $('salesChart');
  let buckets;
  let keyFn;
  if (salesPeriod === 'all') {
    const months = [...new Set(list.map((m) => monthOf(m.date)))].sort();
    buckets = months.map((ym) => ({ key: ym, label: monthLabel(ym).slice(0, 3).toLowerCase() + '/' + ym.slice(2, 4), full: monthLabel(ym) }));
    keyFn = (m) => monthOf(m.date);
  } else {
    const [y, mo] = salesPeriod.split('-').map(Number);
    const days = new Date(y, mo, 0).getDate();
    buckets = Array.from({ length: days }, (_, i) => {
      const dd = String(i + 1).padStart(2, '0');
      return { key: `${salesPeriod}-${dd}`, label: String(i + 1), full: `${dd}/${String(mo).padStart(2, '0')}` };
    });
    keyFn = (m) => m.date;
  }
  const idx = new Map(buckets.map((b, i) => [b.key, i]));
  buckets.forEach((b) => { b.net = 0; b.loss = 0; b.sold = 0; });
  list.forEach((m) => {
    const i = idx.get(keyFn(m));
    if (i === undefined) return;
    if (m.kind === 'venda') { buckets[i].net += movNet(m); buckets[i].sold += parseNum(m.qty); }
    if (m.kind === 'perda') buckets[i].loss += movCost(m);
  });
  const max = Math.max(0, ...buckets.map((b) => Math.max(b.net, b.loss)));

  if (!buckets.length || max <= 0) {
    box.innerHTML = '<div class="empty">Sem vendas ou perdas em ' + esc(periodName) + '. O gráfico aparece quando houver lançamentos.</div>';
    setText('chartNote', '');
  } else {
    const W = Math.max(300, Math.round(box.clientWidth || 720));
    const H = W < 520 ? 190 : 230;
    const pad = { l: W < 520 ? 44 : 56, r: 8, t: 12, b: 24 };
    const iw = W - pad.l - pad.r;
    const ih = H - pad.t - pad.b;
    const nice = (v) => { const p = Math.pow(10, Math.floor(Math.log10(v))); const f = v / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p; };
    const top = nice(max);
    const y = (v) => pad.t + ih - (v / top) * ih;
    const bw = iw / buckets.length;
    let svg = '';
    for (let k = 0; k <= 4; k++) {
      const v = (top / 4) * k;
      svg += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}" class="grid"/>`;
      svg += `<text x="${pad.l - 6}" y="${y(v) + 4}" class="ax" text-anchor="end">${esc(moneyShort(v))}</text>`;
    }
    const every = buckets.length <= 12 ? 1 : W < 520 ? 7 : 5;
    buckets.forEach((b, i) => {
      const x = pad.l + i * bw;
      const wNet = Math.max(2, bw * (b.loss ? 0.44 : 0.66));
      const xNet = x + bw * 0.17;
      if (b.net > 0) {
        svg += `<rect class="b-net" x="${xNet}" y="${y(b.net)}" width="${wNet}" height="${pad.t + ih - y(b.net)}" rx="2" style="animation-delay:${Math.min(i * 18, 500)}ms"><title>${esc(b.full)}: ${esc(brl(b.net))} vendidos (${qty(b.sold)} un.)</title></rect>`;
      }
      if (b.loss > 0) {
        const wl = Math.max(2, bw * 0.24);
        svg += `<rect class="b-loss" x="${xNet + wNet + bw * 0.02}" y="${y(b.loss)}" width="${wl}" height="${pad.t + ih - y(b.loss)}" rx="2" style="animation-delay:${Math.min(i * 18, 500)}ms"><title>${esc(b.full)}: ${esc(brl(b.loss))} perdidos</title></rect>`;
      }
      const last = buckets.length - 1;
      if (i % every === 0 ? (i === last || last - i >= every / 2) : i === last) {
        svg += `<text x="${x + bw / 2}" y="${H - 6}" class="ax" text-anchor="middle">${esc(b.label)}</text>`;
      }
    });
    box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" class="chart" role="img" aria-label="Vendas e perdas em ${esc(periodName)}">${svg}</svg>`;
    box.dataset.w = String(W);
    const best = buckets.reduce((a, b) => (b.net > a.net ? b : a));
    const withSales = buckets.filter((b) => b.net > 0).length;
    setText('chartNote', best.net > 0
      ? `Melhor ${salesPeriod === 'all' ? 'mês' : 'dia'}: ${best.full} com ${brl(best.net)} · ${withSales} ${salesPeriod === 'all' ? (withSales === 1 ? 'mês' : 'meses') : (withSales === 1 ? 'dia' : 'dias')} com venda`
      : 'Só perdas no período.');
  }

  // ---- listas com barras
  const group = (items, keyF) => {
    const map = new Map();
    items.forEach((m) => {
      const k = keyF(m);
      if (!map.has(k)) map.set(k, { label: k, value: 0, qty: 0, count: 0, profit: 0 });
      const g = map.get(k);
      g.qty += parseNum(m.qty);
      g.count++;
      g.profit += movProfit(m);
      g.value += m.kind === 'venda' ? movNet(m) : movCost(m);
    });
    return [...map.values()].sort((a, b) => b.value - a.value);
  };
  const sales = list.filter((m) => m.kind === 'venda');
  const losses = list.filter((m) => m.kind === 'perda');
  barList('rTop', group(sales, (m) => m.recipeName).slice(0, 6),
    (g) => `${qty(g.qty)} un. · lucro ${brl(g.profit)}`, 'good', 'Nenhuma venda no período.');
  barList('rLoss', group(losses, (m) => m.reason || 'Sem motivo'),
    (g) => `${qty(g.qty)} un.`, 'bad', 'Nenhuma perda no período.');
  barList('rLossProd', group(losses, (m) => m.recipeName).slice(0, 6),
    (g) => `${qty(g.qty)} un.`, 'bad', 'Nenhuma perda no período.');
  barList('rPay', group(sales, (m) => m.payment || 'Não informado'),
    (g) => `${g.count} ${g.count === 1 ? 'venda' : 'vendas'}`, 'blue', 'Nenhuma venda no período.');
}

function barList(id, rows, subFn, cls, emptyMsg) {
  const el = $(id);
  if (!rows.length) { el.innerHTML = `<p class="help">${esc(emptyMsg)}</p>`; return; }
  const max = Math.max(...rows.map((r) => r.value)) || 1;
  el.innerHTML = rows.map((r, i) => `
    <div class="bar-row">
      <div class="bar-top"><span>${esc(r.label)}</span><b>${esc(brl(r.value))}</b></div>
      <div class="bar ${cls}"><i style="width:${Math.max(2, (r.value / max) * 100)}%;animation-delay:${i * 60}ms"></i></div>
      <small>${esc(subFn(r))}</small>
    </div>`).join('');
}

// ---------------------------------------------------------------- planilha (CSV para Excel)
function downloadCsv() {
  const list = getMovements().filter(inPeriod)
    .sort((a, b) => String(a.date).localeCompare(String(b.date)));
  if (!list.length) { toast('Não há lançamentos no período.', 'error'); return; }

  const num = (n) => (Number.isFinite(n) ? n : 0).toFixed(2).replace('.', ',');
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const header = ['Data', 'Tipo', 'Receita / Descrição', 'Quantidade', 'Preço unit.', 'Desconto', 'Valor líquido', 'Custo', 'Lucro', 'Pagamento / Motivo', 'Validade', 'Observação'];
  const rows = list.map((m) => [
    fmtDate(m.date),
    MOV_KINDS[m.kind]?.label || m.kind,
    m.kind === 'despesa' ? m.desc : m.recipeName,
    m.kind === 'despesa' ? '' : qty(m.qty),
    m.kind === 'venda' ? num(parseNum(m.unitPrice)) : '',
    m.kind === 'venda' ? num(parseNum(m.discount)) : '',
    m.kind === 'venda' ? num(movNet(m)) : '',
    num(movCost(m)),
    m.kind === 'producao' ? '' : num(movProfit(m)),
    m.payment || m.reason || '',
    m.expiry ? fmtDate(m.expiry) : '',
    m.note || ''
  ]);
  const csv = '﻿' + [header, ...rows].map((r) => r.map(cell).join(';')).join('\r\n');

  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `vendas-${salesPeriod === 'all' ? 'todas' : salesPeriod}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast('Planilha baixada. Abra no Excel ou Google Planilhas.');
}

// ---------------------------------------------------------------- abas
function showView(view) {
  const v = ['pricing', 'sales', 'stock'].includes(view) ? view : 'pricing';
  $('viewPricing').hidden = v !== 'pricing';
  $('viewSales').hidden = v !== 'sales';
  if ($('viewStock')) $('viewStock').hidden = v !== 'stock';
  $('pricingActions').hidden = v !== 'pricing';
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.view === v));
  try { localStorage.setItem('doces_aba', v); } catch (e) { /* ignora */ }
  if (v === 'sales') renderSales();
  if (v === 'stock') { if (typeof renderStockArea === 'function') renderStockArea(); else if (typeof renderStock === 'function') renderStock(); }
  const el = { pricing: $('viewPricing'), sales: $('viewSales'), stock: $('viewStock') }[v];
  if (el) { el.classList.remove('view-enter'); void el.offsetWidth; el.classList.add('view-enter'); }
  window.scrollTo({ top: 0 });
}

// ---------------------------------------------------------------- eventos
document.addEventListener('DOMContentLoaded', () => {
  if (!$('viewSales')) return;

  fillSelect($('movPayment'), PAYMENTS, 'Pix');
  fillSelect($('movReason'), LOSS_REASONS, LOSS_REASONS[0]);
  $('movDate').value = todayISO();

  document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => showView(t.dataset.view)));

  document.querySelectorAll('input[name="movKind"]').forEach((el) => {
    el.addEventListener('change', () => { movKind = el.value; applyKind(); });
  });

  $('movRecipe').addEventListener('change', () => {
    const r = selectedRecipe();
    if (r) $('movPrice').value = moneyToInput(r.price);
    autoProductionFields();
    renderLotTag();
    updatePreview();
  });
  $('movDate').addEventListener('change', () => { autoProductionFields(); updatePreview(); });
  $('movExpiry').addEventListener('input', () => { expiryTouched = !!$('movExpiry').value; updatePreview(); });
  $('movStorage').addEventListener('change', () => { storageTouched = true; updatePreview(); });
  $('movLotTag').addEventListener('click', (e) => {
    if (e.target.id === 'clearLot') { pendingLot = null; renderLotTag(); updatePreview(); }
  });
  $('btnPrintSales').addEventListener('click', () => {
    const name = salesPeriod === 'all' ? 'Todo o período' : monthLabel(salesPeriod);
    printReport('Relatório de vendas e perdas', name);
  });
  let rw;
  window.addEventListener('resize', () => {
    clearTimeout(rw);
    rw = setTimeout(() => {
      const box = $('salesChart');
      if (!$('viewSales').hidden && box && Math.abs((box.clientWidth || 0) - parseNum(box.dataset.w)) > 30) renderSales();
    }, 200);
  });

  if ($('movStockOut')) $('movStockOut').addEventListener('change', updatePreview);
  ['movQty', 'movPrice', 'movDiscount', 'movDiscountMode', 'movAmount', 'movDate'].forEach((id) => {
    $(id).addEventListener('input', updatePreview);
  });

  // Enter em qualquer campo do formulário lança
  document.querySelector('.mov-form').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); addMovement(); }
  });

  $('btnAddMov').addEventListener('click', addMovement);
  $('salesPeriod').addEventListener('change', (e) => { salesPeriod = e.target.value; renderSales(); });
  $('movBody').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-del]');
    if (btn) deleteMovement(btn.dataset.del);
  });
  $('btnCsv').addEventListener('click', downloadCsv);

  // Backup também nesta aba (usa o mesmo arquivo da aba Precificação)
  $('btnExportSales').addEventListener('click', exportBackup);
  $('btnImportSales').addEventListener('click', () => $('importFile').click());

  renderRecipeSelect();
  const r = selectedRecipe();
  if (r) $('movPrice').value = moneyToInput(r.price);
  applyKind();

  let lastView = 'pricing';
  try { lastView = localStorage.getItem('doces_aba') || 'pricing'; } catch (e) { /* ignora */ }
  showView(lastView);
});
