'use strict';

/* ==========================================================================
   COMO USAR (tutorial passo a passo)
   Abre sozinho na primeira vez. Depois, pelo botão "? Como usar" no topo.
   "Mostrar na tela" leva até a parte do sistema e destaca onde mexer.
   ========================================================================== */

const GUIDE_SEEN_KEY = 'doces_tutorial_visto';
const FOLDS_KEY = 'doces_paineis_abertos';

const GUIDE_STEPS = [
  {
    title: 'Bem-vindo! Veja como tudo se liga',
    body: `
      <p>O sistema tem 3 telas, e uma alimenta a outra:</p>
      <ol class="g-flow">
        <li><b>Estoque</b><span>você registra o que comprou</span></li>
        <li><b>Precificação</b><span>monta a receita e descobre o preço</span></li>
        <li><b>Vendas e lucro</b><span>lança o que produziu, vendeu e perdeu</span></li>
      </ol>
      <p>Quando você lança uma <b>produção</b>, os ingredientes saem do estoque e os doces prontos aparecem para vender. Quando <b>vende</b>, eles saem dos prontos.</p>
      <p class="g-tip">Leva uns 2 minutos. Você pode reabrir este guia quando quiser no botão <b>? Como usar</b>, lá no topo.</p>`
  },
  {
    title: '1. Registre o que você comprou',
    body: `
      <p>Em <b>Estoque → Ingredientes</b>, toque em <b>+ Registrar compra</b> e preencha:</p>
      <ul>
        <li>o produto, a data da compra e a <b>validade</b>;</li>
        <li>quantas embalagens e o tamanho de cada (ex.: 1 caixa de 395 g, ou 27 un);</li>
        <li>o preço de cada embalagem.</li>
      </ul>
      <p class="g-tip">Use sempre o mesmo jeito para o mesmo produto. Se o leite condensado está em <b>un</b> no estoque, use <b>un</b> também na receita; senão o sistema não sabe que é o mesmo item.</p>`,
    show: () => { showView('stock'); showStockSub('ingredientes'); return 'stOpenForm'; }
  },
  {
    title: '2. Use o estoque no dia a dia',
    body: `
      <p>Toque no nome de um produto para abrir. Lá você:</p>
      <ul>
        <li><b>dá baixa</b> do que usou (e escolhe de qual compra tirar, se tiver mais de uma);</li>
        <li>vê as compras, toca em <b>Editar</b> para corrigir algo;</li>
        <li>abre o <b>histórico</b> e pode <b>desfazer</b> uma baixa errada.</li>
      </ul>
      <p class="g-tip">Em <b>Comprado × usado</b>, no fim da tela, você vê quanto já comprou e usou de cada coisa.</p>`,
    show: () => { showView('stock'); showStockSub('ingredientes'); return 'stockList'; }
  },
  {
    title: '3. Monte a receita',
    body: `
      <p>Em <b>Precificação</b>:</p>
      <ul>
        <li>dê um nome e diga quantas unidades a receita rende;</li>
        <li>coloque a <b>validade depois de pronto</b> e onde guardar (tem sugestão);</li>
        <li>adicione os ingredientes: o preço é puxado do que você já cadastrou;</li>
        <li>escolha quanto quer ganhar (100%, 200%…) e toque em <b>Salvar receita</b>.</li>
      </ul>
      <p class="g-tip">Quer ver um exemplo pronto? <button type="button" class="linkish" data-gex="geladinho">Abrir exemplo de geladinho</button> ou <button type="button" class="linkish" data-gex="brigadeiro">de brigadeiro</button>.</p>`,
    show: () => { showView('pricing'); return 'recipeName'; }
  },
  {
    title: '4. Fez a receita? Lance a produção',
    body: `
      <p>Em <b>Vendas e lucro</b>, escolha <b>Produção</b>, a receita e quantos doces saíram.</p>
      <ul>
        <li>A validade já vem preenchida pela receita;</li>
        <li>os ingredientes saem do estoque sozinhos (o que vence antes sai primeiro);</li>
        <li>os doces aparecem em <b>Estoque → Doces prontos</b>.</li>
      </ul>
      <p class="g-tip">Se a receita usa algo que você não controla no estoque, tudo bem: só esse item não é descontado.</p>`,
    show: () => { prefillMovement('producao', null); return 'movCard'; }
  },
  {
    title: '5. Lance vendas e perdas',
    body: `
      <p>Ainda em <b>Vendas e lucro</b>:</p>
      <ul>
        <li><b>Venda</b>: quantidade, preço e desconto. O sistema mostra o lucro e quantos prontos sobram;</li>
        <li><b>Perda</b>: o que derreteu, caiu, venceu ou foi dado. Entra como prejuízo;</li>
        <li><b>Despesa</b>: gastos fora da receita, como entrega ou taxa de app.</li>
      </ul>
      <p class="g-tip">No topo da tela aparece se o mês está no <b>lucro</b> ou no <b>prejuízo</b>. O relatório com gráfico fica mais abaixo.</p>`,
    show: () => { prefillMovement('venda', null); return 'movCard'; }
  },
  {
    title: '6. Fique de olho na validade',
    body: `
      <p>Quando algo está para vencer, aparece um <b>aviso no topo</b> de qualquer tela e um número vermelho na aba Estoque.</p>
      <p>Em <b>Estoque → Validades</b> você vê tudo o que tem, ordenado pelo vencimento, e como guardar cada coisa. Dá para imprimir.</p>`,
    show: () => { showView('stock'); showStockSub('validade'); return 'vReport'; }
  },
  {
    title: '7. Faça backup de vez em quando',
    body: `
      <p>Tudo fica salvo <b>neste aparelho</b>, no navegador. Se limpar o navegador ou trocar de aparelho, perde.</p>
      <p>Toque em <b>Baixar backup</b> (em Vendas e lucro ou em Precificação) e guarde o arquivo no Drive ou mande para você no WhatsApp. Para recuperar, use <b>Restaurar backup</b>.</p>
      <p class="g-tip">Pronto! Comece registrando suas compras.</p>`,
    show: () => { showView('sales'); return 'btnExportSales'; }
  }
];

let guideStep = 0;

function renderGuideStep() {
  const s = GUIDE_STEPS[guideStep];
  setText('gStepNum', guideStep === 0 ? 'Como usar' : `Passo ${guideStep} de ${GUIDE_STEPS.length - 1}`);
  setText('gTitle', s.title);
  $('gBody').innerHTML = s.body;
  $('gDots').innerHTML = GUIDE_STEPS.map((_, i) => `<button type="button" class="${i === guideStep ? 'on' : ''}" data-gdot="${i}" aria-label="Ir para o passo ${i}"></button>`).join('');
  $('gPrev').hidden = guideStep === 0;
  $('gShow').hidden = !s.show;
  setText('gNext', guideStep === 0 ? 'Começar' : guideStep === GUIDE_STEPS.length - 1 ? 'Terminar' : 'Próximo');
  const body = $('gBody');
  body.classList.remove('g-anim'); void body.offsetWidth; body.classList.add('g-anim');
}

function openGuide(step = 0) {
  guideStep = Math.max(0, Math.min(step, GUIDE_STEPS.length - 1));
  $('guideOverlay').hidden = false;
  document.body.classList.add('guide-open');
  renderGuideStep();
  setTimeout(() => $('gNext').focus(), 50);
}

function closeGuide() {
  $('guideOverlay').hidden = true;
  document.body.classList.remove('guide-open');
  try { localStorage.setItem(GUIDE_SEEN_KEY, '1'); } catch (e) { /* ignora */ }
}

/** Fecha o guia, vai até a parte certa e destaca onde mexer */
function showGuideTarget() {
  const s = GUIDE_STEPS[guideStep];
  if (!s.show) return;
  const back = guideStep;
  closeGuide();
  const id = s.show();
  const el = id && $(id);
  if (!el) return;
  setTimeout(() => {
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.classList.remove('tour-hl'); void el.offsetWidth; el.classList.add('tour-hl');
    setTimeout(() => el.classList.remove('tour-hl'), 3200);
    const next = back < GUIDE_STEPS.length - 1 ? back + 1 : null;
    showGuideResume(next);
  }, 380);
}

/** Botãozinho flutuante para voltar ao tutorial depois de "Mostrar na tela" */
function showGuideResume(next) {
  let b = $('guideResume');
  if (!b) {
    b = document.createElement('button');
    b.type = 'button';
    b.id = 'guideResume';
    b.className = 'guide-resume no-print';
    document.body.appendChild(b);
    b.addEventListener('click', () => { const n = Number(b.dataset.next); b.remove(); openGuide(Number.isFinite(n) ? n : 0); });
  }
  if (next === null) { b.remove(); return; }
  b.dataset.next = String(next);
  b.textContent = `Continuar o tutorial (passo ${next} de ${GUIDE_STEPS.length - 1}) →`;
}

// ---------------------------------------------------------------- painéis que abrem e fecham
function setupFolds() {
  let open = {};
  try { open = JSON.parse(localStorage.getItem(FOLDS_KEY) || '{}') || {}; } catch (e) { open = {}; }
  document.querySelectorAll('details.fold[id]').forEach((d) => {
    if (open[d.id]) d.open = true;
    d.addEventListener('toggle', () => {
      open[d.id] = d.open;
      try { localStorage.setItem(FOLDS_KEY, JSON.stringify(open)); } catch (e) { /* ignora */ }
      // o gráfico precisa da largura real, que só existe com o painel aberto
      if (d.id === 'foldReport' && d.open && typeof renderSales === 'function') renderSales();
    });
  });
}

// ---------------------------------------------------------------- eventos
document.addEventListener('DOMContentLoaded', () => {
  if (!$('guideOverlay')) return;
  setupFolds();
  $('btnGuide').addEventListener('click', () => openGuide(0));
  $('gClose').addEventListener('click', closeGuide);
  $('gPrev').addEventListener('click', () => { guideStep = Math.max(0, guideStep - 1); renderGuideStep(); });
  $('gNext').addEventListener('click', () => {
    if (guideStep >= GUIDE_STEPS.length - 1) { closeGuide(); const r = $('guideResume'); if (r) r.remove(); return; }
    guideStep++;
    renderGuideStep();
  });
  $('gShow').addEventListener('click', showGuideTarget);
  $('gDots').addEventListener('click', (e) => {
    const d = e.target.closest('[data-gdot]');
    if (d) { guideStep = Number(d.dataset.gdot); renderGuideStep(); }
  });
  $('gBody').addEventListener('click', (e) => {
    const b = e.target.closest('[data-gex]');
    if (!b) return;
    const ex = EXAMPLES[b.dataset.gex];
    if (!ex || !confirmDiscard()) return;
    closeGuide();
    showView('pricing');
    openRecipe(ex, `Exemplo "${ex.name}" aberto. Só fica salvo se você tocar em Salvar.`);
  });
  $('guideOverlay').addEventListener('click', (e) => { if (e.target.id === 'guideOverlay') closeGuide(); });
  document.addEventListener('keydown', (e) => {
    if ($('guideOverlay').hidden) return;
    if (e.key === 'Escape') closeGuide();
    if (e.key === 'ArrowRight') $('gNext').click();
    if (e.key === 'ArrowLeft' && guideStep > 0) $('gPrev').click();
  });

  let seen = '1';
  try { seen = localStorage.getItem(GUIDE_SEEN_KEY) || ''; } catch (e) { /* ignora */ }
  if (!seen) setTimeout(() => openGuide(0), 400);
});
