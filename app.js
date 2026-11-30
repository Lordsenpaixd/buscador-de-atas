/*
 * Buscador de Atas de Registro de Preço — integração com a API pública do PNCP.
 *
 * Endpoints usados (todos aceitam chamadas do navegador / CORS):
 *  - Busca:       https://pncp.gov.br/api/search/?tipos_documento=ata&q=...
 *  - Contratação: https://pncp.gov.br/api/consulta/v1/orgaos/{cnpj}/compras/{ano}/{seq}
 *                 (fornece valorTotalHomologado / valorTotalEstimado)
 *  - Arquivos:    https://pncp.gov.br/api/pncp/v1/orgaos/{cnpj}/compras/{ano}/{seq}/atas/{seqAta}/arquivos
 */
(() => {
  'use strict';

  const API_BUSCA = 'https://pncp.gov.br/api/search/';
  const API_CONSULTA = 'https://pncp.gov.br/api/consulta/v1';
  const API_PNCP = 'https://pncp.gov.br/api/pncp/v1';
  const SITE_PNCP = 'https://pncp.gov.br/app';

  const TAM_PAGINA_SEM_FILTRO = 20;  // sem filtro de valor: 1 página por clique
  const TAM_PAGINA_COM_FILTRO = 50;  // com filtro: varre páginas maiores
  const ALVO_POR_CARGA = 20;         // quantas atas mostrar a cada "carregar mais"
  const MAX_PAGINAS_POR_CARGA = 10;  // limite de varredura por clique (com filtro)
  const LIMITE_JANELA_BUSCA = 10000; // a busca do PNCP não pagina além disso
  const LOTE_VALORES = 50;           // contratações consultadas por requisição de valores

  const UFS = ['AC','AL','AM','AP','BA','CE','DF','ES','GO','MA','MG','MS','MT','PA','PB','PE','PI','PR','RJ','RN','RO','RR','RS','SC','SE','SP','TO'];

  const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
  const num = new Intl.NumberFormat('pt-BR');

  // ---------- elementos ----------
  const $ = (id) => document.getElementById(id);
  const el = {
    form: $('form-busca'), q: $('q'), uf: $('uf'), status: $('status'), ordenacao: $('ordenacao'),
    min: $('valor-min'), max: $('valor-max'), erroForm: $('erro-form'),
    btnBuscar: $('btn-buscar'), btnLimpar: $('btn-limpar'), btnMais: $('btn-mais'),
    statusBusca: $('status-busca'), resultados: $('resultados'),
    barra: $('barra-resultados'), contador: $('contador'), ordemLocal: $('ordem-local'),
    tpl: $('tpl-card'),
  };

  UFS.forEach((uf) => el.uf.add(new Option(uf, uf)));

  // ---------- estado ----------
  let estado = novoEstado();
  function novoEstado(params = null) {
    return {
      params, token: Symbol('busca'), proximaPagina: 1, fim: false, total: 0,
      analisadas: 0, vistos: new Set(), resultados: [], carregando: false,
    };
  }

  const cacheValores = new Map();  // chave da compra -> Promise<{homologado, estimado}>
  const cacheArquivos = new Map(); // chave da ata -> Promise<arquivos[]>

  // ---------- utilidades ----------
  function parseValor(texto) {
    let s = String(texto || '').replace(/[R$\s]/g, '');
    if (!s) return null;
    if (s.includes(',')) {
      s = s.replace(/\./g, '').replace(',', '.');
    } else if (/^\d{1,3}(\.\d{3})+$/.test(s)) {
      s = s.replace(/\./g, ''); // "10.000" -> 10000
    }
    const n = Number(s);
    return Number.isFinite(n) && n >= 0 ? n : NaN;
  }

  function formatarCampoValor(input) {
    const v = parseValor(input.value);
    if (v !== null && !Number.isNaN(v)) {
      input.value = v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }
  }

  function formatarData(iso) {
    if (!iso) return '—';
    const [a, m, d] = String(iso).slice(0, 10).split('-');
    return d && m && a ? `${d}/${m}/${a}` : iso;
  }

  function formatarCnpj(c) {
    const s = String(c || '').replace(/\D/g, '');
    return s.length === 14 ? s.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5') : c || '';
  }

  // "/atas/{cnpj}/{ano}/{seqCompra}/{seqAta}"
  function partesDaAta(item) {
    const m = String(item.item_url || '').match(/\/atas\/(\d+)\/(\d+)\/(\d+)\/(\d+)/);
    if (!m) return null;
    return { cnpj: m[1], ano: m[2], seqCompra: m[3], seqAta: m[4] };
  }

  async function buscarJSON(url, { tentativas = 3, timeout = 30000 } = {}) {
    let ultimoErro;
    for (let i = 0; i < tentativas; i++) {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), timeout);
      try {
        const r = await fetch(url, { signal: ctl.signal, headers: { Accept: 'application/json' } });
        if (r.status === 204 || r.status === 404) return null;
        if (r.ok) {
          const txt = await r.text();
          return txt ? JSON.parse(txt) : null;
        }
        ultimoErro = new Error(`PNCP respondeu HTTP ${r.status}`);
        if (r.status < 500 && r.status !== 429) break; // erro do cliente: não adianta repetir
      } catch (e) {
        // Quando o PNCP limita as requisições (HTTP 429) a resposta vem sem cabeçalho CORS,
        // e o navegador só informa "Failed to fetch".
        ultimoErro = e.name === 'AbortError'
          ? new Error('tempo esgotado ao consultar o PNCP')
          : new Error('o PNCP não respondeu (instabilidade ou limite de requisições; aguarde alguns segundos)');
      } finally {
        clearTimeout(t);
      }
      if (i < tentativas - 1) await new Promise((res) => setTimeout(res, 1500 * (i + 1)));
    }
    throw ultimoErro;
  }

  // ---------- acesso à API ----------
  function buscarPagina(params, pagina, tamanho) {
    const u = new URL(API_BUSCA);
    u.searchParams.set('q', params.q);
    u.searchParams.set('tipos_documento', 'ata');
    u.searchParams.set('ordenacao', params.ordenacao);
    u.searchParams.set('pagina', String(pagina));
    u.searchParams.set('tam_pagina', String(tamanho));
    u.searchParams.set('status', params.status);
    if (params.uf) u.searchParams.set('ufs', params.uf);
    return buscarJSON(u.toString());
  }

  // Id PNCP da ata = "{id da contratação}-{seq da ata}", ex.: 03277610000125-1-000437/2026-000002
  function controleCompra(item) {
    const c = String(item.numero_controle_pncp || '');
    return /^\d{14}-\d+-\d+\/\d{4}-\d+$/.test(c) ? c.replace(/-\d+$/, '') : null;
  }

  /*
   * A API de consulta do PNCP tem limite de requisições bem baixo por IP. Por isso os
   * valores são obtidos EM LOTE: uma única chamada à API de busca (documentos "edital",
   * que são as contratações) com "idA" OR "idB" OR ... traz valorTotalHomologado e
   * valorTotalEstimado de todas as contratações da página de uma vez.
   */
  async function carregarValoresEmLote(itens) {
    const pendentes = [...new Set(itens.map(controleCompra).filter((c) => c && !cacheValores.has(c)))];
    for (let i = 0; i < pendentes.length; i += LOTE_VALORES) {
      const lote = pendentes.slice(i, i + LOTE_VALORES);
      const u = new URL(API_BUSCA);
      u.searchParams.set('q', lote.map((c) => `"${c}"`).join(' OR '));
      u.searchParams.set('tipos_documento', 'edital');
      u.searchParams.set('status', 'todos');
      u.searchParams.set('pagina', '1');
      u.searchParams.set('tam_pagina', '100');
      try {
        const dados = await buscarJSON(u.toString());
        const porId = new Map(((dados && dados.items) || []).map((d) => [d.numero_controle_pncp, d]));
        lote.forEach((c) => {
          const d = porId.get(c);
          cacheValores.set(c, d
            ? { homologado: d.valor_total_homologado, estimado: d.valor_total_estimado }
            : { naoEncontrado: true });
        });
      } catch (e) {
        lote.forEach((c) => cacheValores.set(c, { erro: true }));
      }
    }
    // Contratações que a busca não trouxe: tenta a API de consulta, uma por vez (são raras).
    for (const c of pendentes.filter((c) => cacheValores.get(c).naoEncontrado).slice(0, 5)) {
      const m = c.match(/^(\d{14})-\d+-0*(\d+)\/(\d{4})$/);
      if (!m) continue;
      try {
        const d = await buscarJSON(`${API_CONSULTA}/orgaos/${m[1]}/compras/${m[3]}/${m[2]}`, { tentativas: 1 });
        if (d) cacheValores.set(c, { homologado: d.valorTotalHomologado, estimado: d.valorTotalEstimado });
      } catch (_) { /* mantém "não informado" */ }
    }
  }

  function valorEmCache(item) {
    const c = controleCompra(item);
    return c && cacheValores.has(c) ? cacheValores.get(c) : { naoEncontrado: true };
  }

  // Consulta o valor de uma contratação isolada (botão "tentar de novo" do card).
  async function recarregarValor(item) {
    const c = controleCompra(item);
    if (c) cacheValores.delete(c);
    await carregarValoresEmLote([item]);
    return valorEmCache(item);
  }

  function valorEfetivo(v) {
    if (!v || v.erro) return null;
    if (Number(v.homologado) > 0) return { valor: Number(v.homologado), tipo: 'homologado' };
    if (Number(v.estimado) > 0) return { valor: Number(v.estimado), tipo: 'estimado' };
    return null;
  }

  function obterArquivos(item) {
    const p = partesDaAta(item);
    if (!p) return Promise.resolve([]);
    const chave = `${p.cnpj}/${p.ano}/${p.seqCompra}/${p.seqAta}`;
    if (!cacheArquivos.has(chave)) {
      const prom = buscarJSON(`${API_PNCP}/orgaos/${p.cnpj}/compras/${p.ano}/${p.seqCompra}/atas/${p.seqAta}/arquivos`)
        .then((a) => (Array.isArray(a) ? a : []))
        .catch((e) => { cacheArquivos.delete(chave); throw e; });
      cacheArquivos.set(chave, prom);
    }
    return cacheArquivos.get(chave);
  }

  // ---------- filtros ----------
  function lerParametros() {
    const min = parseValor(el.min.value);
    const max = parseValor(el.max.value);
    if (Number.isNaN(min) || Number.isNaN(max)) return { erro: 'Informe valores numéricos válidos (ex.: 10.000,00).' };
    if (min !== null && max !== null && min > max) return { erro: 'O valor mínimo não pode ser maior que o valor máximo.' };
    return {
      q: el.q.value.trim(), uf: el.uf.value, status: el.status.value, ordenacao: el.ordenacao.value,
      min, max, temFiltroValor: min !== null || max !== null,
    };
  }

  function passaNoFiltro(params, ve) {
    if (!params.temFiltroValor) return true;
    if (!ve) return false; // sem valor conhecido não dá para afirmar que está na faixa
    if (params.min !== null && ve.valor < params.min) return false;
    if (params.max !== null && ve.valor > params.max) return false;
    return true;
  }

  // ---------- renderização ----------
  function situacao(item) {
    if (item.cancelado) return ['Cancelada', 'cancelada'];
    const fim = item.data_fim_vigencia && new Date(item.data_fim_vigencia + 'T23:59:59');
    if (fim && fim < new Date()) return ['Encerrada', 'encerrada'];
    return ['Vigente', 'vigente'];
  }

  function criarCard(item) {
    const card = el.tpl.content.firstElementChild.cloneNode(true);
    const q = (s) => card.querySelector(s);
    const [rotSit, classeSit] = situacao(item);

    q('.titulo').textContent = item.title || `Ata ${item.numero_controle_pncp || ''}`;
    q('.selo').textContent = rotSit;
    q('.selo').classList.add(classeSit);
    q('.objeto').textContent = item.description || 'Objeto não informado.';
    q('.orgao').textContent = `${item.orgao_nome || '—'}${item.orgao_cnpj ? ' · ' + formatarCnpj(item.orgao_cnpj) : ''}`;
    q('.unidade').textContent = [item.unidade_codigo, item.unidade_nome].filter(Boolean).join(' - ') || '—';
    q('.local').textContent = [item.municipio_nome, item.uf].filter(Boolean).join('/') || '—';
    q('.vigencia').textContent = `${formatarData(item.data_inicio_vigencia)} a ${formatarData(item.data_fim_vigencia)}`;
    q('.modalidade').textContent = item.modalidade_licitacao_nome || '—';
    q('.controle').textContent = item.numero_controle_pncp || '—';

    const link = q('.link-pncp');
    link.href = item.item_url ? SITE_PNCP + item.item_url : 'https://pncp.gov.br';

    q('.btn-pdf').addEventListener('click', (ev) => baixarPdf(item, card, ev.currentTarget));
    definirValor(card, undefined);
    return card;
  }

  function definirValor(card, v, r) {
    const box = card.querySelector('.valor-box');
    const rot = card.querySelector('.valor-rotulo');
    const val = card.querySelector('.valor');
    box.classList.remove('estimado', 'sem-valor');
    box.title = '';
    if (v === undefined) {
      box.classList.add('sem-valor');
      rot.textContent = 'Valor';
      val.innerHTML = '<span class="spinner"></span>carregando';
      return;
    }
    const ve = valorEfetivo(v);
    if (!ve) {
      box.classList.add('sem-valor');
      rot.textContent = 'Valor';
      if (v && v.erro && r) {
        val.textContent = 'Indisponível · ';
        const tentar = Object.assign(document.createElement('button'), { type: 'button', className: 'link-btn', textContent: 'tentar de novo' });
        tentar.addEventListener('click', async () => {
          definirValor(card, undefined);
          const nv = await recarregarValor(r.item);
          r.ve = valorEfetivo(nv);
          definirValor(card, nv, r);
        });
        val.append(tentar);
      } else {
        val.textContent = 'Não informado no PNCP';
      }
      return;
    }
    if (ve.tipo === 'estimado') {
      box.classList.add('estimado');
      rot.textContent = 'Valor estimado';
      box.title = 'A licitação ainda não tem valor homologado; exibindo o valor total estimado.';
    } else {
      rot.textContent = 'Valor homologado';
      box.title = 'Valor total homologado da licitação que originou esta ata.';
    }
    val.textContent = brl.format(ve.valor);
  }

  async function baixarPdf(item, card, btn) {
    const area = card.querySelector('.arquivos');
    const textoOriginal = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span>Buscando arquivo…';
    try {
      const arquivos = await obterArquivos(item);
      area.replaceChildren();
      if (!arquivos.length) {
        area.hidden = false;
        area.append(Object.assign(document.createElement('p'), { textContent: 'Nenhum arquivo foi publicado para esta ata no PNCP.' }));
        return;
      }
      const principal = arquivos.find((a) => a.tipoDocumentoId === 11)
        || arquivos.find((a) => /ata/i.test(`${a.tipoDocumentoNome} ${a.titulo}`))
        || arquivos[0];
      dispararDownload(principal.url);

      if (arquivos.length > 1) {
        area.hidden = false;
        area.append(Object.assign(document.createElement('p'), { textContent: 'Outros arquivos desta ata:' }));
        const ul = document.createElement('ul');
        arquivos.forEach((a) => {
          const li = document.createElement('li');
          const link = Object.assign(document.createElement('a'), { href: a.url, textContent: a.titulo || `Arquivo ${a.sequencialDocumento}` });
          li.append(link, ` (${a.tipoDocumentoNome || 'documento'})`);
          ul.append(li);
        });
        area.append(ul);
      }
    } catch (e) {
      area.hidden = false;
      area.replaceChildren(Object.assign(document.createElement('p'), { textContent: `Não foi possível obter o arquivo: ${e.message}` }));
    } finally {
      btn.disabled = false;
      btn.innerHTML = textoOriginal;
    }
  }

  // O PNCP entrega o arquivo com "Content-Disposition: attachment", então
  // navegar até a URL baixa o PDF sem sair da página.
  function dispararDownload(url) {
    const a = document.createElement('a');
    a.href = url;
    a.rel = 'noopener';
    document.body.append(a);
    a.click();
    a.remove();
  }

  function atualizarStatus(html, erro = false) {
    el.statusBusca.innerHTML = erro ? `<span class="erro">${html}</span>` : html;
  }

  function atualizarContador() {
    const n = estado.resultados.length;
    el.barra.hidden = n === 0;
    const filtro = estado.params && estado.params.temFiltroValor;
    el.contador.textContent = filtro
      ? `${num.format(n)} ata(s) na faixa de valor · ${num.format(estado.analisadas)} analisada(s) de ${num.format(estado.total)}`
      : `${num.format(n)} de ${num.format(estado.total)} ata(s)`;
  }

  function aplicarOrdemLocal() {
    const ordem = el.ordemLocal.value;
    const lista = [...estado.resultados];
    if (ordem) {
      const v = (r) => (r.ve ? r.ve.valor : -1);
      lista.sort((a, b) => (ordem === 'valor-desc' ? v(b) - v(a) : (v(a) < 0 ? Infinity : v(a)) - (v(b) < 0 ? Infinity : v(b))));
    }
    el.resultados.append(...lista.map((r) => r.card));
  }

  // ---------- fluxo de busca ----------
  async function carregar() {
    if (estado.carregando || estado.fim) return;
    const est = estado;
    const params = est.params;
    est.carregando = true;
    el.btnMais.hidden = true;
    const avisoVazio = el.resultados.querySelector('.vazio');
    if (avisoVazio) avisoVazio.remove();
    el.btnBuscar.disabled = true;

    const tam = params.temFiltroValor ? TAM_PAGINA_COM_FILTRO : TAM_PAGINA_SEM_FILTRO;
    let novos = 0;
    let paginas = 0;

    try {
      while (!est.fim && novos < ALVO_POR_CARGA && paginas < MAX_PAGINAS_POR_CARGA) {
        atualizarStatus(`<span class="spinner"></span>${params.temFiltroValor
          ? `Analisando valores… ${num.format(est.analisadas)} ata(s) verificada(s), ${num.format(est.resultados.length)} na faixa`
          : 'Buscando atas no PNCP…'}`);

        const dados = await buscarPagina(params, est.proximaPagina, tam);
        if (est !== estado) return; // nova busca iniciada no meio do caminho

        const itens = (dados && dados.items) || [];
        est.total = (dados && dados.total) || 0;
        est.proximaPagina++;
        paginas++;
        if (itens.length < tam || (est.proximaPagina - 1) * tam >= Math.min(est.total, LIMITE_JANELA_BUSCA)) est.fim = true;

        const ineditos = itens.filter((it) => !est.vistos.has(it.id) && est.vistos.add(it.id));

        if (!params.temFiltroValor) {
          // Sem filtro: mostra os cards na hora e preenche os valores quando o lote chegar.
          const novosRes = ineditos.map((item) => ({ item, card: criarCard(item), ve: null }));
          novosRes.forEach((r) => { est.resultados.push(r); el.resultados.append(r.card); });
          est.analisadas += ineditos.length;
          novos += ineditos.length;
          atualizarContador();
          await carregarValoresEmLote(ineditos);
          if (est !== estado) return;
          novosRes.forEach((r) => {
            const v = valorEmCache(r.item);
            r.ve = valorEfetivo(v);
            definirValor(r.card, v, r);
          });
        } else {
          await carregarValoresEmLote(ineditos);
          if (est !== estado) return;
          ineditos.forEach((item) => {
            const v = valorEmCache(item);
            const ve = valorEfetivo(v);
            est.analisadas++;
            if (!passaNoFiltro(params, ve)) return;
            const r = { item, card: criarCard(item), ve };
            definirValor(r.card, v, r);
            est.resultados.push(r);
            el.resultados.append(r.card);
            novos++;
          });
        }
        atualizarContador();
      }

      if (el.ordemLocal.value) aplicarOrdemLocal();

      if (est.resultados.length === 0) {
        el.resultados.innerHTML = '';
        const vazio = document.createElement('div');
        vazio.className = 'vazio';
        vazio.textContent = est.fim
          ? 'Nenhuma ata encontrada com esses filtros.'
          : `Nenhuma ata na faixa de valor entre as ${num.format(est.analisadas)} analisadas até agora. Clique em "Continuar procurando" para analisar mais.`;
        el.resultados.append(vazio);
      }

      if (est.fim) {
        atualizarStatus(est.total > LIMITE_JANELA_BUSCA && est.resultados.length
          ? 'Fim da janela de resultados do PNCP. Refine a palavra-chave ou a UF para ver outras atas.'
          : est.resultados.length ? 'Todos os resultados foram carregados.' : '');
      } else {
        atualizarStatus('');
        el.btnMais.textContent = params.temFiltroValor && novos === 0 ? 'Continuar procurando' : 'Carregar mais resultados';
        el.btnMais.hidden = false;
      }
    } catch (e) {
      if (est !== estado) return;
      atualizarStatus(`Erro ao consultar o PNCP: ${e.message}. Tente novamente em instantes.`, true);
      el.btnMais.textContent = 'Tentar novamente';
      el.btnMais.hidden = false;
    } finally {
      if (est === estado) {
        est.carregando = false;
        el.btnBuscar.disabled = false;
      }
    }
  }

  function iniciarBusca() {
    const params = lerParametros();
    el.erroForm.hidden = !params.erro;
    if (params.erro) { el.erroForm.textContent = params.erro; return; }
    formatarCampoValor(el.min);
    formatarCampoValor(el.max);

    estado = novoEstado(params);
    el.resultados.replaceChildren();
    el.barra.hidden = true;
    el.ordemLocal.value = '';
    salvarNaUrl(params);
    carregar();
  }

  // ---------- URL compartilhável ----------
  function salvarNaUrl(p) {
    const u = new URLSearchParams();
    if (p.q) u.set('q', p.q);
    if (p.uf) u.set('uf', p.uf);
    if (p.status !== 'vigente') u.set('status', p.status);
    if (p.ordenacao !== '-data') u.set('ordem', p.ordenacao);
    if (p.min !== null) u.set('min', String(p.min));
    if (p.max !== null) u.set('max', String(p.max));
    try { history.replaceState(null, '', `${location.pathname}${u.toString() ? '?' + u : ''}`); } catch (_) { /* file:// etc. */ }
  }

  function lerDaUrl() {
    const u = new URLSearchParams(location.search);
    if (!u.toString()) return false;
    el.q.value = u.get('q') || '';
    if (UFS.includes(u.get('uf'))) el.uf.value = u.get('uf');
    if (u.get('status') === 'todos') el.status.value = 'todos';
    if (['relevancia', 'data', '-data'].includes(u.get('ordem'))) el.ordenacao.value = u.get('ordem');
    const fmt = (v) => (v && Number.isFinite(Number(v)) ? Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 2 }) : '');
    el.min.value = fmt(u.get('min'));
    el.max.value = fmt(u.get('max'));
    return true;
  }

  // ---------- eventos ----------
  el.form.addEventListener('submit', (ev) => { ev.preventDefault(); iniciarBusca(); });
  el.btnMais.addEventListener('click', () => carregar());
  el.ordemLocal.addEventListener('change', aplicarOrdemLocal);
  [el.min, el.max].forEach((i) => i.addEventListener('blur', () => formatarCampoValor(i)));
  el.btnLimpar.addEventListener('click', () => {
    el.form.reset();
    el.erroForm.hidden = true;
    iniciarBusca();
  });

  lerDaUrl();
  iniciarBusca();
})();
