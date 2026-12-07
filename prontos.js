'use strict';

/* ==========================================================================
   DOCES PRONTOS, VALIDADE E ARMAZENAMENTO

   Doces prontos: cada Produção lançada (aba Vendas) vira um lote com
   quantidade, validade e onde guardar. As vendas e perdas tiram desse lote:
     - se a perda foi lançada a partir de um lote, sai daquele lote;
     - o resto sai primeiro do lote que vence antes (venda nunca usa lote vencido,
       se houver outro bom).
   Nada disso é gravado à parte: é recalculado a partir dos lançamentos, então
   excluir uma venda ou produção sempre deixa o estoque certo.

   Relatório de validade: junta ingredientes e doces prontos, ordenado por
   vencimento, com onde guardar cada coisa.
   ========================================================================== */

const FG_SOON_DAYS = 2;                 // doce pronto "vencendo": vence em até 2 dias
const STOCK_SUB_KEY = 'doces_estoque_aba';
const ALERT_KEY = 'doces_aviso_validade';

const PLACES = {
  freezer: {
    label: 'Freezer', short: 'Freezer',
    tip: 'Mantenha a −18 °C, em embalagem bem fechada. O que descongelou não deve voltar para o freezer.'
  },
  geladeira: {
    label: 'Geladeira', short: 'Geladeira',
    tip: 'Entre 0 °C e 5 °C, em pote fechado, longe de alimentos com cheiro forte. Evite a porta, que esquenta mais.'
  },
  ambiente: {
    label: 'Temperatura ambiente', short: 'Ambiente',
    tip: 'Local fresco, seco e longe do sol e do fogão. Feche bem tudo o que já foi aberto.'
  }
};

/* Sugestões de validade e local para o doce pronto (o tipo de doce manda).
   São só pontos de partida: a validade real depende da sua receita. */
const SHELF_HINTS = [
  ['geladinho', 60, 'freezer'], ['sacolé', 60, 'freezer'], ['picolé', 60, 'freezer'], ['sorvete', 60, 'freezer'],
  ['brigadeiro', 3, 'ambiente'], ['beijinho', 3, 'ambiente'], ['cajuzinho', 3, 'ambiente'], ['bicho de pé', 3, 'ambiente'],
  ['trufa', 10, 'ambiente'], ['cone trufado', 7, 'ambiente'], ['cone', 7, 'ambiente'], ['pão de mel', 10, 'ambiente'],
  ['brownie', 5, 'ambiente'], ['cookie', 10, 'ambiente'],
  ['bolo de pote', 4, 'geladeira'], ['fatia de bolo', 3, 'geladeira'], ['copo da felicidade', 3, 'geladeira'],
  ['ovo de colher', 5, 'geladeira'], ['mousse', 3, 'geladeira'], ['pudim', 3, 'geladeira'], ['torta', 3, 'geladeira'],
  ['pavê', 3, 'geladeira'], ['bombom de morango', 2, 'geladeira'], ['morango do amor', 2, 'geladeira']
];

/* Onde guardar cada ingrediente (pelo nome). A ordem importa: o primeiro que bater vale. */
const ING_STORAGE = [
  [/casquinha|biscoito|wafer|negresco|bolacha/, 'ambiente', 'pote bem fechado, para não amolecer'],
  [/polpa|sorvete|congelad/, 'freezer', ''],
  [/creme de leite fresco|nata|manteiga|margarina|\bovos?\b|queijo|requeij|cream cheese|iogurte|chantilly|leite fresco/, 'geladeira', ''],
  [/morango|uva|kiwi|framboesa|mirtilo|amora|cereja|frutas? vermelhas?/, 'geladeira', 'lave só na hora de usar'],
  [/leite condensado|creme de leite|doce de leite|leite em p[oó]|\bleite\b/, 'ambiente', 'depois de aberto, guarde na geladeira em pote fechado e use em até 3 dias'],
  [/chocolate|cacau|granulado|confeito|gotas/, 'ambiente', 'longe do calor, para não derreter nem ficar esbranquiçado'],
  [/coco ralado|a[çc][úu]car|farinha|amido|maisena|liga|emulsificante|saborizante|ess[êe]ncia|fermento|gelatina|corante|amendoim|castanha|paçoca/, 'ambiente', 'pote bem fechado, longe da umidade'],
  [/saquinho|forminha|embalagem|caixinha|\bpotes?\b|palito|fita|etiqueta|\bcopos?\b|tampa|colher/, 'ambiente', ''],
  [/manga|banana|maracuj|lim[ãa]o|abacaxi|laranja|ma[çc][ãa]|\bcoco\b|abacate|goiaba/, 'geladeira', 'depois de cortada, em pote fechado na geladeira']
];

let fgFilter = 'all';
let vFilter = 'all';
let stockSub = 'prontos';
const openFinished = new Set();

// ---------------------------------------------------------------- ajudantes
function placeTag(p) {
  return PLACES[p]
    ? `<span class="place p-${p}">${esc(PLACES[p].short)}</span>`
    : '<span class="place p-none">sem local</span>';
}

function shelfHint(label) {
  const l = String(label || '').trim().toLowerCase();
  if (!l) return null;
  const h = SHELF_HINTS.find(([t]) => l === t || l.startsWith(t));
  return h ? { days: h[1], place: h[2] } : null;
}

function ingredientStorage(name) {
  const n = String(name || '').toLowerCase();
  const h = ING_STORAGE.find(([re]) => re.test(n));
  return h ? { place: h[1], note: h[2] } : null;
}

function dayWord(d) {
  if (d === null) return 'sem validade';
  if (d < -1) return `venceu há ${-d} dias`;
  if (d === -1) return 'venceu ontem';
  if (d === 0) return 'vence hoje';
  if (d === 1) return 'vence amanhã';
  return `vence em ${d} dias`;
}

function fgExpiry(iso) {
  const d = daysUntil(iso);
  if (d === null) return { cls: 'none', text: 'sem validade', days: null };
  if (d < 0) return { cls: 'bad', text: `venceu em ${fmtDate(iso)}`, days: d };
  if (d <= FG_SOON_DAYS) return { cls: 'soon', text: dayWord(d), days: d };
  return { cls: 'ok', text: `vence ${fmtDate(iso)}`, days: d };
}

const isValidLot = (l) => { const d = daysUntil(l.expiry); return d === null || d >= 0; };

// ---------------------------------------------------------------- estoque de doces prontos
function finishedStock() {
  const movs = getMovements();
  const info = new Map(savedRecipeInfo().map((r) => [r.id, r]));
  const keyOf = (m) => m.recipeId || m.recipeName;
  const groups = new Map();

  movs.forEach((m) => {
    if (m.kind !== 'producao') return;
    const k = keyOf(m);
    if (!groups.has(k)) groups.set(k, { key: k, recipeId: m.recipeId, name: m.recipeName, label: m.label || 'un.', lots: [] });
    const q = parseNum(m.qty);
    groups.get(k).lots.push({
      id: m.id, date: m.date, expiry: m.expiry || '', storage: m.storage || '',
      qty: q, left: q, sold: 0, lost: 0, note: m.note || ''
    });
  });

  const order = (a, b) => (a.expiry || '9999-12-31').localeCompare(b.expiry || '9999-12-31')
    || String(a.date).localeCompare(String(b.date));

  return [...groups.values()].map((g) => {
    g.lots.sort(order);
    const outs = movs
      .filter((m) => (m.kind === 'venda' || m.kind === 'perda') && keyOf(m) === g.key)
      .sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.createdAt).localeCompare(String(b.createdAt)));

    const take = (lot, m, n) => {
      lot.left -= n;
      if (m.kind === 'venda') lot.sold += n; else lot.lost += n;
    };
    const rest = [];
    outs.forEach((m) => {
      let n = parseNum(m.qty);
      const lot = m.lotId && g.lots.find((l) => l.id === m.lotId);
      if (lot) { const t = Math.min(Math.max(0, lot.left), n); take(lot, m, t); n -= t; }
      if (n > 1e-9) rest.push([m, n]);
    });
    let over = 0;
    rest.forEach(([m, n]) => {
      // venda: primeiro os lotes que ainda estavam bons no dia; perda: o que vence antes
      const goodOnDay = (l) => !l.expiry || l.expiry >= m.date;
      const passes = m.kind === 'venda' ? [g.lots.filter(goodOnDay), g.lots] : [g.lots];
      for (const lots of passes) {
        for (const lot of lots) {
          if (n <= 1e-9) break;
          if (lot.left <= 1e-9) continue;
          const t = Math.min(lot.left, n);
          take(lot, m, t);
          n -= t;
        }
      }
      over += Math.max(0, n);
    });

    const r = info.get(g.recipeId);
    g.name = r ? r.name : (g.name || 'Receita excluída');
    g.label = r ? r.label : g.label;
    g.price = r ? r.price : 0;
    g.unitCost = r ? r.unitCost : 0;
    g.recipeStorage = r ? r.storage : '';
    g.exists = !!r;
    g.lots.forEach((l) => { l.left = Math.max(0, Math.round(l.left * 1000) / 1000); });
    g.active = g.lots.filter((l) => l.left > 1e-9);
    g.left = g.active.reduce((s, l) => s + l.left, 0);
    g.activeQty = g.active.reduce((s, l) => s + l.qty, 0);
    g.valid = g.active.filter(isValidLot).reduce((s, l) => s + l.left, 0);
    g.expiredQty = g.left - g.valid;
    g.over = Math.round(over * 1000) / 1000;
    g.value = g.left * g.price;
    g.next = g.active.find((l) => daysUntil(l.expiry) !== null) || null;
    g.storage = (g.active[0] && g.active[0].storage) || g.recipeStorage || '';
    const d = g.next ? daysUntil(g.next.expiry) : null;
    g.status = !g.active.length ? 'empty' : d !== null && d < 0 ? 'expired' : d !== null && d <= FG_SOON_DAYS ? 'soon' : 'ok';
    return g;
  });
}

/** Quantos doces prontos tem de uma receita (null = você não lança produção dessa receita) */
function availableFor(recipeId) {
  if (!recipeId) return null;
  const g = finishedStock().find((x) => x.recipeId === recipeId);
  return g ? { left: g.left, valid: g.valid, next: g.next, over: g.over } : null;
}

function finishedAlertCount() {
  return finishedStock().filter((g) => g.status === 'soon' || g.status === 'expired').length;
}

// ---------------------------------------------------------------- tela: doces prontos
function renderFinished() {
  const all = finishedStock();
  const active = all.filter((g) => g.left > 0);
  const units = active.reduce((s, g) => s + g.left, 0);
  const value = active.reduce((s, g) => s + g.value, 0);
  const lots = active.flatMap((g) => g.active.map((l) => ({ g, l, d: daysUntil(l.expiry) })));
  const soon = lots.filter((x) => x.d !== null && x.d >= 0 && x.d <= FG_SOON_DAYS);
  const expired = lots.filter((x) => x.d !== null && x.d < 0);
  const soonUnits = soon.reduce((s, x) => s + x.l.left, 0);
  const expUnits = expired.reduce((s, x) => s + x.l.left, 0);
  const expCost = expired.reduce((s, x) => s + x.l.left * x.g.unitCost, 0);

  countTo('fgUnits', units, (n) => `${qty(Math.round(n))} un.`);
  setText('fgUnitsSub', active.length ? `${active.length} ${active.length === 1 ? 'receita' : 'receitas'} · ${lots.length} ${lots.length === 1 ? 'lote' : 'lotes'}` : 'nada pronto');
  countTo('fgValue', value, brl);
  countTo('fgSoon', soonUnits, (n) => `${qty(Math.round(n))} un.`);
  setText('fgSoonSub', soon.length ? [...new Set(soon.map((x) => x.g.name))].slice(0, 2).join(', ') : 'nada vencendo');
  countTo('fgExpired', expUnits, (n) => `${qty(Math.round(n))} un.`);
  setText('fgExpiredSub', expired.length ? `${brl(expCost)} de custo` : 'nenhum vencido');
  $('fgSoonCard').className = 'kpi' + (soon.length ? ' warn' : '');
  $('fgExpiredCard').className = 'kpi' + (expired.length ? ' bad' : '');

  const banner = $('fgStatus');
  banner.className = 'status-banner';
  banner.hidden = false;
  if (!all.length) {
    banner.textContent = 'Nenhuma produção lançada ainda. Quando fizer uma receita, use "Lançar produção": os ingredientes saem do estoque e os doces aparecem aqui prontos para vender.';
  } else if (expired.length) {
    banner.classList.add('bad');
    banner.textContent = `Venceram: ${[...new Set(expired.map((x) => x.g.name))].join(', ')} (${qty(expUnits)} un.). Não venda: abra os lotes e lance como perda.`;
  } else if (soon.length) {
    banner.classList.add('warn');
    banner.textContent = `Venda primeiro: ${soon.map((x) => `${x.g.name} (${qty(x.l.left)} un., ${dayWord(x.d)})`).join(', ')}.`;
  } else {
    banner.hidden = true;      // tudo certo: os números de cima já contam a história
  }

  document.querySelectorAll('#fgFilter .chip').forEach((c) => c.classList.toggle('active', c.dataset.f === fgFilter));
  const rank = { expired: 0, soon: 1, ok: 2, empty: 3 };
  const shown = all
    .filter((g) => (fgFilter === 'all' ? g.status !== 'empty' : g.status === fgFilter))
    .sort((a, b) => rank[a.status] - rank[b.status] || a.name.localeCompare(b.name, 'pt-BR'));

  const box = $('fgList');
  if (!shown.length) {
    const msg = {
      all: all.length ? 'Nenhum doce pronto agora. Veja em "Acabaram" o que já foi vendido.' : 'Nada por aqui ainda.',
      soon: 'Nenhum doce vencendo nos próximos dias.', expired: 'Nenhum doce vencido.', empty: 'Nenhuma receita acabou.'
    };
    box.innerHTML = `<div class="empty">${esc(msg[fgFilter])}</div>`;
    return;
  }

  box.innerHTML = shown.map((g) => {
    const e = g.next ? fgExpiry(g.next.expiry) : null;
    const pill = g.status === 'empty'
      ? '<span class="exp none">acabou</span>'
      : e ? `<span class="exp ${e.cls}">${esc(e.text)}</span>` : '<span class="exp none">sem validade</span>';
    const open = openFinished.has(g.key);
    const pctLeft = g.activeQty > 0 ? Math.round((g.left / g.activeQty) * 100) : 0;
    const lotsHtml = g.lots.map((l) => {
      const le = fgExpiry(l.expiry);
      const empty = !(l.left > 0);
      return `<tr class="${empty ? 'lot-empty' : ''}">
        <td class="l nowrap">${esc(fmtDate(l.date))}</td>
        <td class="l"><span class="exp ${empty ? 'none' : le.cls}">${esc(l.expiry ? fmtDate(l.expiry) : 'sem validade')}</span></td>
        <td class="nowrap"><b>${qty(l.left)}</b><small> de ${qty(l.qty)}</small></td>
        <td>${l.sold ? qty(l.sold) : '—'}</td>
        <td class="${l.lost ? 'neg' : ''}">${l.lost ? qty(l.lost) : '—'}</td>
        <td class="l">${placeTag(l.storage || g.recipeStorage)}</td>
        <td>${!empty && g.exists ? `<button type="button" class="btn btn-soft btn-xs" data-fglost="${esc(l.id)}" data-key="${esc(g.key)}">Perda</button>` : ''}</td>
      </tr>`;
    }).join('');
    return `
      <div class="st-prod ${g.status}${open ? ' is-open' : ''}">
        <div class="st-head" data-fgtoggle="${esc(g.key)}" role="button" tabindex="0" aria-expanded="${open}" title="${open ? 'Fechar' : 'Abrir: vender, produzir, ver lotes'}">
          <div class="st-name">
            <b>${esc(g.name)}</b>
            <small>${placeTag(g.storage)}${g.expiredQty > 0 ? ` · <span class="neg-txt">${qty(g.expiredQty)} vencido</span>` : ''}</small>
          </div>
          <div class="st-qty"><strong>${qty(g.left)} un.</strong>${pill}</div>
          <span class="chev" aria-hidden="true"></span>
        </div>
        ${g.status !== 'empty' ? `<div class="meter ${g.status}"><i style="width:${pctLeft}%"></i></div>` : ''}
        ${g.over > 0 ? `<p class="over-note">Foram vendidos ou perdidos ${qty(g.over)} a mais do que a produção lançada. Lance a produção que faltou para o estoque bater.</p>` : ''}
        <div class="st-body" ${open ? '' : 'hidden'}>
        <p class="st-info">${g.price ? `vende a ${esc(brl(g.price))}` : 'sem preço'}${g.left ? ` · ${esc(brl(g.value))} em vendas` : ''} · ${g.lots.length} ${g.lots.length === 1 ? 'produção' : 'produções'}</p>
        <div class="st-actions">
          ${g.exists ? `<button type="button" class="btn btn-dark" data-fgsell="${esc(g.key)}" ${g.valid > 0 ? '' : 'disabled'}>Vender</button>
          <button type="button" class="btn btn-soft" data-fgmake="${esc(g.key)}">Produzir mais</button>` : '<span class="help">A receita foi excluída.</span>'}
        </div>
        <div class="st-lots">
          <div class="table-scroll">
            <table class="data-table">
              <thead><tr><th class="l">Feito em</th><th class="l">Validade</th><th>Restam</th><th>Vendidos</th><th>Perdidos</th><th class="l">Guardar</th><th></th></tr></thead>
              <tbody>${lotsHtml}</tbody>
            </table>
          </div>
        </div>
        </div>
      </div>`;
  }).join('');
}

function onFinishedClick(e) {
  const t = e.target.closest('button, [data-fgtoggle]');
  if (!t) return;
  const find = (k) => finishedStock().find((g) => g.key === k);
  if (t.dataset.fgtoggle) {
    const k = t.dataset.fgtoggle;
    if (openFinished.has(k)) openFinished.delete(k); else openFinished.add(k);
    renderFinished();
    return;
  }
  if (t.dataset.fgsell) { const g = find(t.dataset.fgsell); if (g) prefillMovement('venda', g.recipeId); return; }
  if (t.dataset.fgmake) { const g = find(t.dataset.fgmake); if (g) prefillMovement('producao', g.recipeId); return; }
  if (t.dataset.fglost) {
    const g = find(t.dataset.key);
    const lot = g && g.lots.find((l) => l.id === t.dataset.fglost);
    if (!g || !lot) return;
    const d = daysUntil(lot.expiry);
    prefillMovement('perda', g.recipeId, {
      lot: { id: lot.id, recipeId: g.recipeId, date: lot.date, expiry: lot.expiry, left: lot.left },
      qty: lot.left,
      reason: d !== null && d < 0 ? 'Passou da validade' : null
    });
  }
}

// ---------------------------------------------------------------- relatório de validade
function validityRows() {
  const rows = [];
  if (typeof stockProducts === 'function') {
    stockProducts().forEach((p) => p.activeLots.forEach((l) => {
      const left = parseNum(l.qtyLeft);
      const unitPrice = parseNum(l.qtyInitial) > 0 ? parseNum(l.price) / parseNum(l.qtyInitial) : 0;
      const sug = ingredientStorage(l.name);
      rows.push({
        kind: 'ing', name: l.name, qty: fmtStockQty(left, l.unit), expiry: l.expiry || '', date: l.buyDate,
        place: l.storage || (sug ? sug.place : ''), guessed: !l.storage && !!sug,
        note: sug ? sug.note : '', value: left * unitPrice, where: l.note || ''
      });
    }));
  }
  finishedStock().forEach((g) => g.active.forEach((l) => {
    rows.push({
      kind: 'pronto', name: g.name, qty: `${qty(l.left)} un.`, expiry: l.expiry || '', date: l.date,
      place: l.storage || g.recipeStorage || '', guessed: false, note: '', value: l.left * g.price, where: ''
    });
  }));
  return rows;
}

function renderValidity() {
  const all = validityRows();
  const rows = all.filter((r) => vFilter === 'all' || r.kind === vFilter)
    .sort((a, b) => (a.expiry || '9999-12-31').localeCompare(b.expiry || '9999-12-31') || a.name.localeCompare(b.name, 'pt-BR'));
  document.querySelectorAll('#vFilter .chip').forEach((c) => c.classList.toggle('active', c.dataset.f === vFilter));

  const bands = [
    { id: 'bad', title: 'Vencidos', test: (d) => d !== null && d < 0, cls: 'b-bad' },
    { id: 'now', title: 'Vencem em até 3 dias', test: (d) => d !== null && d >= 0 && d <= 3, cls: 'b-warn' },
    { id: 'week', title: 'Vencem nesta semana (4 a 7 dias)', test: (d) => d !== null && d >= 4 && d <= 7, cls: 'b-warn' },
    { id: 'month', title: 'Vencem em até 30 dias', test: (d) => d !== null && d >= 8 && d <= 30, cls: 'b-ok' },
    { id: 'later', title: 'Vencem depois de 30 dias', test: (d) => d !== null && d > 30, cls: 'b-ok' },
    { id: 'none', title: 'Sem validade cadastrada', test: (d) => d === null, cls: 'b-none' }
  ];
  const count = (id) => all.filter((r) => bands.find((b) => b.id === id).test(daysUntil(r.expiry))).length;
  const nBad = count('bad');
  const nSoon = count('now') + count('week');
  const nNone = count('none');

  const st = $('vStatus');
  st.className = 'status-banner';
  if (!all.length) st.textContent = 'O estoque está vazio. Registre compras em Ingredientes e lance produções para ver tudo aqui.';
  else if (nBad) { st.classList.add('bad'); st.textContent = `${nBad} ${nBad === 1 ? 'item vencido' : 'itens vencidos'} no estoque. Tire do caminho e lance como perda (doces) ou dê baixa (ingredientes).`; }
  else if (nSoon) { st.classList.add('warn'); st.textContent = `${nSoon} ${nSoon === 1 ? 'item vence' : 'itens vencem'} nos próximos 7 dias. Use ou venda esses primeiro.`; }
  else { st.classList.add('good'); st.textContent = `Tudo dentro da validade: ${all.length} ${all.length === 1 ? 'item' : 'itens'} no estoque.`; }
  if (nNone && all.length) st.textContent += ` ${nNone} sem validade cadastrada.`;
  setText('vDate', `Gerado em ${new Date().toLocaleDateString('pt-BR')} às ${new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`);

  const box = $('vReport');
  if (!rows.length) {
    box.innerHTML = '<div class="empty">Nada para mostrar com esse filtro.</div>';
  } else {
    let html = '';
    bands.forEach((b) => {
      const list = rows.filter((r) => b.test(daysUntil(r.expiry)));
      if (!list.length) return;
      const total = list.reduce((s, r) => s + r.value, 0);
      html += `<tr class="band ${b.cls}"><td colspan="6"><b>${esc(b.title)}</b> · ${list.length} ${list.length === 1 ? 'item' : 'itens'}${total ? ` · ${esc(brl(total))}` : ''}</td></tr>`;
      html += list.map((r) => {
        const d = daysUntil(r.expiry);
        return `<tr>
          <td class="l nowrap">${r.expiry ? `<b>${esc(fmtDate(r.expiry))}</b><small>${esc(dayWord(d))}</small>` : '—'}</td>
          <td class="l item"><b>${esc(r.name)}</b><small>${r.kind === 'pronto' ? 'feito' : 'comprado'} em ${esc(fmtDate(r.date))}${r.where ? ` · ${esc(r.where)}` : ''}</small></td>
          <td class="l"><span class="kind ${r.kind === 'pronto' ? 'k-venda' : 'k-prod'}">${r.kind === 'pronto' ? 'Doce pronto' : 'Ingrediente'}</span></td>
          <td class="nowrap">${esc(r.qty)}</td>
          <td class="l">${placeTag(r.place)}${r.guessed ? '<small>sugerido</small>' : ''}</td>
          <td class="nowrap">${r.value ? esc(brl(r.value)) : '—'}</td>
        </tr>`;
      }).join('');
    });
    box.innerHTML = `<div class="table-scroll"><table class="data-table v-table">
      <thead><tr><th class="l">Validade</th><th class="l">Item</th><th class="l">Tipo</th><th>Quantidade</th><th class="l">Onde guardar</th><th>Valor</th></tr></thead>
      <tbody>${html}</tbody></table></div>`;
  }
  renderGuide(all);
}

function renderGuide(rows) {
  const names = (place) => [...new Set(rows.filter((r) => r.place === place).map((r) => r.name))];
  const cards = Object.entries(PLACES).map(([key, p]) => {
    const list = names(key);
    return `<div class="guide p-${key}">
      <div class="guide-head"><span class="place p-${key}">${esc(p.short)}</span><b>${esc(p.label)}</b></div>
      <p>${esc(p.tip)}</p>
      ${list.length ? `<div class="guide-items">${list.map((n) => `<span>${esc(n)}</span>`).join('')}</div>` : '<small class="help">Nada guardado aqui agora.</small>'}
    </div>`;
  }).join('');
  const none = [...new Set(rows.filter((r) => !r.place).map((r) => r.name))];
  const notes = [...new Map(rows.filter((r) => r.kind === 'ing' && r.note).map((r) => [r.name.toLowerCase(), r])).values()];
  $('storageGuide').innerHTML = cards
    + (none.length ? `<div class="guide p-none"><div class="guide-head"><span class="place p-none">?</span><b>Sem local definido</b></div>
        <p>Escolha onde guardar no cadastro da receita (doces) ou na compra (ingredientes).</p>
        <div class="guide-items">${none.map((n) => `<span>${esc(n)}</span>`).join('')}</div></div>` : '')
    + (notes.length ? `<div class="guide wide-guide"><div class="guide-head"><b>Cuidados depois de aberto</b></div>
        <ul>${notes.map((r) => `<li><b>${esc(r.name)}:</b> ${esc(r.note)}.</li>`).join('')}</ul></div>` : '');
}

// ---------------------------------------------------------------- aviso de vencimento (todas as telas)
function expiryAlerts() {
  const items = [];
  if (typeof stockProducts === 'function') {
    stockProducts().forEach((p) => p.activeLots.forEach((l) => {
      const d = daysUntil(l.expiry);
      if (d !== null && d <= 2) items.push({ name: l.name, d });
    }));
  }
  finishedStock().forEach((g) => g.active.forEach((l) => {
    const d = daysUntil(l.expiry);
    if (d !== null && d <= 1) items.push({ name: `${g.name} (${qty(l.left)} un.)`, d });
  }));
  return items.sort((a, b) => a.d - b.d);
}

function renderExpiryAlert() {
  const box = $('expiryAlert');
  if (!box) return;
  const items = expiryAlerts();
  const sig = todayISO() + '|' + items.map((i) => i.name + i.d).join(',');
  let dismissed = '';
  try { dismissed = localStorage.getItem(ALERT_KEY) || ''; } catch (e) { /* ignora */ }
  if (!items.length || dismissed === sig) { box.hidden = true; return; }
  box.hidden = false;
  box.dataset.sig = sig;
  box.className = 'alert-bar no-print' + (items.some((i) => i.d < 0) ? ' bad' : '');
  box.innerHTML = `
    <span class="ab-dot"></span>
    <div class="ab-txt"><b>Atenção à validade:</b> ${items.slice(0, 4).map((i) => `${esc(i.name)} <span>${esc(dayWord(i.d))}</span>`).join(' · ')}${items.length > 4 ? ` · e mais ${items.length - 4}` : ''}</div>
    <button type="button" class="btn btn-soft" data-ab="see">Ver validades</button>
    <button type="button" class="icon-btn" data-ab="close" title="Esconder até mudar algo" aria-label="Esconder aviso">${ICONS.close}</button>`;
}

// ---------------------------------------------------------------- abas do estoque
function showStockSub(v) {
  stockSub = ['prontos', 'ingredientes', 'validade'].includes(v) ? v : 'prontos';
  $('svProntos').hidden = stockSub !== 'prontos';
  $('svIngredientes').hidden = stockSub !== 'ingredientes';
  $('svValidade').hidden = stockSub !== 'validade';
  document.querySelectorAll('#stockTabs .subtab').forEach((b) => b.classList.toggle('active', b.dataset.sv === stockSub));
  try { localStorage.setItem(STOCK_SUB_KEY, stockSub); } catch (e) { /* ignora */ }
  const view = { prontos: $('svProntos'), ingredientes: $('svIngredientes'), validade: $('svValidade') }[stockSub];
  view.classList.remove('view-enter'); void view.offsetWidth; view.classList.add('view-enter');
  renderStockArea();
}

function renderStockArea() {
  if (!$('viewStock') || $('viewStock').hidden) return;
  const fs = finishedStock();
  const units = fs.reduce((s, g) => s + g.left, 0);
  setText('cntProntos', units ? qty(units) : '');
  if (stockSub === 'prontos') renderFinished();
  else if (stockSub === 'ingredientes') renderStock();
  else renderValidity();
}

// ---------------------------------------------------------------- eventos
document.addEventListener('DOMContentLoaded', () => {
  if (!$('viewStock')) return;
  try { stockSub = localStorage.getItem(STOCK_SUB_KEY) || 'prontos'; } catch (e) { /* ignora */ }
  ['prontos', 'ingredientes', 'validade'].forEach((v) => {
    const id = { prontos: 'svProntos', ingredientes: 'svIngredientes', validade: 'svValidade' }[v];
    $(id).hidden = v !== stockSub;
  });
  document.querySelectorAll('#stockTabs .subtab').forEach((b) => {
    b.classList.toggle('active', b.dataset.sv === stockSub);
    b.addEventListener('click', () => showStockSub(b.dataset.sv));
  });
  $('fgList').addEventListener('click', onFinishedClick);
  $('fgList').addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.dataset && e.target.dataset.fgtoggle) { e.preventDefault(); e.target.click(); }
  });
  $('fgFilter').addEventListener('click', (e) => {
    const c = e.target.closest('.chip');
    if (c) { fgFilter = c.dataset.f; renderFinished(); }
  });
  $('fgProduce').addEventListener('click', () => prefillMovement('producao', null));
  $('vFilter').addEventListener('click', (e) => {
    const c = e.target.closest('.chip');
    if (c) { vFilter = c.dataset.f; renderValidity(); }
  });
  $('btnPrintValidity').addEventListener('click', () => {
    renderValidity();
    printReport('Relatório de validade do estoque', `Gerado em ${new Date().toLocaleDateString('pt-BR')}`);
  });
  $('expiryAlert').addEventListener('click', (e) => {
    const b = e.target.closest('[data-ab]');
    if (!b) return;
    if (b.dataset.ab === 'close') {
      try { localStorage.setItem(ALERT_KEY, $('expiryAlert').dataset.sig || ''); } catch (err) { /* ignora */ }
      $('expiryAlert').hidden = true;
    } else {
      showView('stock');
      showStockSub('validade');
    }
  });
  renderExpiryAlert();
});
