'use strict';

/*
 * Rumo à Aprovação — controle de estudos para concursos.
 * Estrutura: concursos -> disciplinas -> tópicos, com status
 * (pendente, em andamento, finalizado, em revisão), teoria, questões,
 * % de acertos e revisões espaçadas de 24h, 7 dias e 30 dias.
 * Começa vazio: quem usa cadastra o concurso e alimenta o conteúdo.
 * Padrão: dados só neste telefone (localStorage), sem conta e sem internet.
 * Opcional: salvar também num repositório privado do GitHub, com token fino
 * limitado somente àquele repositório, configurado neste aparelho.
 */

const CONFIG_KEY = 'rumo.config.v1';
const CACHE_KEY = 'rumo.cache.v1';
const PENDING_KEY = 'rumo.pending.v1';
const API_BASE = 'https://api.github.com';
const COLLECTIONS = ['concursos', 'disciplinas', 'topicos'];
const STATUS = {
  pendente: 'Pendente',
  andamento: 'Em andamento',
  finalizado: 'Finalizado',
  revisao: 'Em revisão'
};
const REVISAO_DIAS = [1, 7, 30];
const REVISAO_LABEL = { 1: '24h', 7: '7 dias', 30: '30 dias' };

function emptyData() {
  return { version: 1, updatedAt: null, concursos: [], disciplinas: [], topicos: [], questionPacks: [] };
}

function toNumber(value) {
  if (value === '' || value == null) return null;
  const plain = Number(String(value).replace(',', '.'));
  return Number.isFinite(plain) ? plain : null;
}
function toInt(value) {
  const n = Math.floor(toNumber(value) || 0);
  return n > 0 ? n : 0;
}

function normalizeData(input) {
  const base = emptyData();
  if (!input || typeof input !== 'object' || Array.isArray(input)) return base;
  base.version = Number(input.version) || 1;
  base.updatedAt = input.updatedAt || null;
  COLLECTIONS.forEach((key) => {
    base[key] = Array.isArray(input[key])
      ? input[key].filter((item) => item && typeof item === 'object' && !Array.isArray(item)).map((item) => ({ ...item }))
      : [];
  });
  base.questionPacks = Array.isArray(input.questionPacks) ? input.questionPacks : [];
  base.concursos.forEach((c, i) => {
    c.nome = String(c.nome || 'Concurso sem nome');
    if (typeof c.ordem !== 'number') c.ordem = i;
  });
  base.disciplinas.forEach((d, i) => {
    d.nome = String(d.nome || 'Disciplina sem nome');
    d.bloco = String(d.bloco || '');
    if (typeof d.ordem !== 'number') d.ordem = i;
  });
  base.topicos.forEach((t, i) => {
    t.nome = String(t.nome || 'Tópico sem nome');
    t.assunto = String(t.assunto || '');
    if (!STATUS[t.status]) t.status = 'pendente';
    t.teoriaLida = Boolean(t.teoriaLida);
    t.questoesFeitas = toInt(t.questoesFeitas);
    t.questoesAcertos = Math.min(toInt(t.questoesAcertos), t.questoesFeitas);
    t.anotacoes = String(t.anotacoes || '');
    if (!Array.isArray(t.revisoes)) t.revisoes = [];
    t.revisoes = t.revisoes.filter((r) => r && r.data).map((r) => ({
      dias: Number(r.dias) || 1,
      data: String(r.data).slice(0, 10),
      concluidaEm: r.concluidaEm || null
    }));
    if (typeof t.ordem !== 'number') t.ordem = i;
  });
  return base;
}

function clone(value) { return JSON.parse(JSON.stringify(value)); }

function encodeBase64Utf8(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function decodeBase64Utf8(base64) {
  const binary = atob(String(base64 || '').replace(/\s/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

function isConflictStatus(status) { return status === 409 || status === 422; }

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#039;');
}

function makeId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

function todayISO() {
  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 10);
}

function addDaysISO(iso, days) {
  const d = new Date(String(iso).slice(0, 10) + 'T00:00:00');
  d.setDate(d.getDate() + days);
  const local = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 10);
}

function formatDate(value) {
  if (!value) return '';
  const parts = String(value).slice(0, 10).split('-');
  if (parts.length !== 3) return String(value);
  return parts[2] + '/' + parts[1] + '/' + parts[0];
}

function daysBetween(fromISO, toISO) {
  const a = new Date(String(fromISO).slice(0, 10) + 'T00:00:00');
  const b = new Date(String(toISO).slice(0, 10) + 'T00:00:00');
  return Math.round((b - a) / 86400000);
}

const state = {
  view: 'home',
  data: emptyData(),
  sha: null,
  config: null,
  syncStatus: 'not-configured',
  syncMessage: 'Configurar',
  pending: null,
  conflict: null,
  saving: false,
  saveQueued: false,
  concursoId: null,
  expanded: {},
  statusFilter: 'todos',
  search: ''
};

function storageGet(key) {
  try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : null; }
  catch (_) { return null; }
}
function storageSet(key, value) {
  try {
    if (value == null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch (_) { /* continua em memória */ }
}

function cloudEnabled() {
  return Boolean(state.config && state.config.cloudEnabled && state.config.owner && state.config.repo && state.config.token);
}

function loadLocalState() {
  state.config = storageGet(CONFIG_KEY);
  const cache = storageGet(CACHE_KEY);
  if (cache && cache.data) { state.data = normalizeData(cache.data); state.sha = cache.sha || null; }
  state.pending = storageGet(PENDING_KEY);
  if (state.pending && state.pending.data) {
    state.data = normalizeData(state.pending.data);
    state.sha = state.pending.baseSha || state.sha;
  }
  if (!cloudEnabled()) {
    state.syncStatus = 'local'; state.syncMessage = 'Só neste telefone';
    state.pending = null;
  } else if (state.pending) {
    state.syncStatus = 'pending'; state.syncMessage = 'Nuvem pendente';
  } else {
    state.syncStatus = 'idle'; state.syncMessage = 'Nuvem ativa';
  }
  if (!state.concursoId && state.data.concursos.length) {
    state.concursoId = sorted(state.data.concursos)[0].id;
  }
}

function saveCache() {
  storageSet(CACHE_KEY, { data: state.data, sha: state.sha, savedAt: new Date().toISOString() });
}
function savePending() { storageSet(PENDING_KEY, state.pending || null); }

function setSync(status, message) {
  state.syncStatus = status; state.syncMessage = message;
  renderSyncButton(); renderBanner();
}

function apiUrl() {
  const cfg = state.config;
  const path = String(cfg.path || 'dados.json').split('/').map(encodeURIComponent).join('/');
  return API_BASE + '/repos/' + encodeURIComponent(cfg.owner) + '/' + encodeURIComponent(cfg.repo) + '/contents/' + path;
}

async function githubRequest(method, body, requestOptions) {
  const cfg = state.config;
  const opts = requestOptions || {};
  const url = opts.url || (apiUrl() + (method === 'GET' ? '?ref=' + encodeURIComponent(cfg.branch || 'main') : ''));
  const response = await fetch(url, {
    method,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: 'Bearer ' + cfg.token,
      'X-GitHub-Api-Version': '2022-11-28',
      ...(body ? { 'Content-Type': 'application/json' } : {})
    },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store'
  });
  let payload = null;
  const text = await response.text();
  if (text) { try { payload = JSON.parse(text); } catch (_) { payload = null; } }
  if (!response.ok) {
    const error = new Error((payload && payload.message) || ('Erro ' + response.status));
    error.status = response.status;
    throw error;
  }
  return payload;
}

function friendlyError(error) {
  if (!navigator.onLine) return 'Sem conexão com a internet. As alterações ficaram guardadas neste aparelho.';
  if (error && error.status === 401) return 'O token foi recusado ou expirou. Gere um novo token limitado e atualize a configuração.';
  if (error && error.status === 403) return 'O GitHub recusou o acesso. Confira se o token é fino, está válido e tem Contents: Read and write somente no repositório de dados.';
  if (error && error.status === 404) return 'Repositório, branch ou arquivo não encontrado. Confira usuário, repositório privado, branch e caminho.';
  return 'Não foi possível sincronizar agora. As alterações ficaram guardadas neste aparelho.';
}

async function fetchRemote() {
  const payload = await githubRequest('GET');
  if (!payload || !payload.sha) throw new Error('Resposta inesperada do GitHub.');
  let content = payload.content;
  if (typeof content !== 'string' || !content) {
    const cfg = state.config;
    const blobUrl = API_BASE + '/repos/' + encodeURIComponent(cfg.owner) + '/' +
      encodeURIComponent(cfg.repo) + '/git/blobs/' + encodeURIComponent(payload.sha);
    const blob = await githubRequest('GET', null, { url: blobUrl });
    content = blob && blob.content;
  }
  if (typeof content !== 'string' || !content) throw new Error('O GitHub não retornou o conteúdo do arquivo de dados.');
  return { data: normalizeData(JSON.parse(decodeBase64Utf8(content))), sha: payload.sha || null };
}

async function createInitialRemote() {
  const initial = normalizeData(state.data);
  initial.updatedAt = new Date().toISOString();
  const payload = await githubRequest('PUT', {
    message: 'Rumo à Aprovação: criar arquivo inicial de dados',
    content: encodeBase64Utf8(JSON.stringify(initial, null, 2) + '\n'),
    branch: state.config.branch || 'main'
  });
  return { data: initial, sha: payload && payload.content ? payload.content.sha : null };
}

async function loadRemote(options) {
  const opts = options || {};
  if (!cloudEnabled()) { setSync('local', 'Só neste telefone'); return false; }
  if (state.pending && !opts.force) { setSync('pending', 'Nuvem pendente'); return false; }
  setSync('syncing', 'Sincronizando…');
  try {
    let remote;
    try { remote = await fetchRemote(); }
    catch (error) {
      if (error.status !== 404) throw error;
      remote = await createInitialRemote();
    }
    state.data = remote.data; state.sha = remote.sha;
    state.pending = null; state.conflict = null;
    if (!state.data.concursos.find((c) => c.id === state.concursoId)) {
      state.concursoId = state.data.concursos.length ? sorted(state.data.concursos)[0].id : null;
    }
    saveCache(); savePending();
    setSync('ok', 'Nuvem sincronizada');
    render();
    checkNotifications();
    return true;
  } catch (error) {
    setSync('error', 'Erro ao sincronizar');
    if (!opts.silent) showToast(friendlyError(error));
    renderBanner(error);
    return false;
  }
}

async function saveRemote(explicitOverwrite) {
  if (!cloudEnabled()) {
    state.pending = null; savePending(); saveCache();
    setSync('local', 'Só neste telefone');
    return false;
  }
  if (state.saving) { state.saveQueued = true; return false; }
  state.saving = true;
  state.data.updatedAt = new Date().toISOString();
  state.pending = { data: clone(state.data), baseSha: state.sha, savedAt: new Date().toISOString() };
  savePending(); saveCache();
  setSync('syncing', 'Salvando…');
  try {
    const body = {
      message: 'Rumo à Aprovação: atualizar registros (' + (state.config.recorderName || 'aparelho') + ')',
      content: encodeBase64Utf8(JSON.stringify(state.data, null, 2) + '\n'),
      branch: state.config.branch || 'main'
    };
    if (state.sha) body.sha = state.sha;
    const payload = await githubRequest('PUT', body);
    state.sha = payload && payload.content ? payload.content.sha : state.sha;
    state.pending = null; state.conflict = null;
    savePending(); saveCache();
    setSync('ok', 'Nuvem sincronizada');
    if (explicitOverwrite) showToast('Suas alterações foram salvas.');
    checkNotifications();
    return true;
  } catch (error) {
    if (isConflictStatus(error.status)) {
      try {
        const remote = await fetchRemote();
        state.conflict = {
          localData: clone(state.data), serverData: remote.data,
          serverSha: remote.sha, detectedAt: new Date().toISOString()
        };
        setSync('conflict', 'Conflito');
        renderBanner();
        showToast('Outra alteração foi salva antes. Nada foi sobrescrito.');
      } catch (_) {
        setSync('pending', 'Nuvem pendente'); renderBanner(error);
      }
    } else {
      setSync('pending', 'Nuvem pendente'); renderBanner(error); showToast(friendlyError(error));
    }
    return false;
  } finally {
    state.saving = false;
    if (state.saveQueued && !state.conflict) { state.saveQueued = false; saveRemote(false); }
  }
}

function checkNotifications() {
  if (typeof window !== 'undefined' && window.AppPrefs) window.AppPrefs.checkNow();
}

function markChanged() {
  state.data.updatedAt = new Date().toISOString();
  saveCache(); render();
  checkNotifications();
  if (cloudEnabled()) {
    state.pending = { data: clone(state.data), baseSha: state.sha, savedAt: new Date().toISOString() };
    savePending(); saveRemote(false);
  }
}

async function resolveConflictUseServer() {
  if (!state.conflict) return;
  state.data = normalizeData(state.conflict.serverData);
  state.sha = state.conflict.serverSha;
  state.pending = null; state.conflict = null;
  savePending(); saveCache();
  setSync('ok', 'Nuvem sincronizada'); render();
  showToast('Versão mais recente do GitHub carregada.');
}

async function resolveConflictKeepLocal() {
  if (!state.conflict) return;
  state.data = normalizeData(state.conflict.localData);
  state.sha = state.conflict.serverSha;
  state.conflict = null;
  renderBanner();
  await saveRemote(true);
  render();
}

function el(id) { return typeof document !== 'undefined' ? document.getElementById(id) : null; }

let toastTimer = null;
function showToast(message) {
  const toast = el('toast');
  if (!toast) return;
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 4200);
}

function renderSyncButton() {
  const button = el('syncButton');
  if (!button) return;
  button.textContent = state.syncMessage;
  button.className = 'sync-button' +
    (state.syncStatus === 'ok' ? ' ok' :
     state.syncStatus === 'pending' || state.syncStatus === 'conflict' ? ' warn' :
     state.syncStatus === 'error' ? ' error' : '');
}

function renderBanner(error) {
  const banner = el('statusBanner');
  if (!banner) return;
  if (state.conflict) {
    banner.className = 'status-banner';
    banner.innerHTML = '<strong>Conflito de sincronização.</strong> Outra versão foi salva no GitHub antes da sua. ' +
      'Nada foi sobrescrito. Escolha qual versão fica:' +
      '<div class="banner-actions">' +
      '<button type="button" class="btn small" data-action="conflict-server">Usar versão do GitHub</button>' +
      '<button type="button" class="btn small secondary" data-action="conflict-local">Manter minhas alterações</button></div>';
    banner.hidden = false;
    return;
  }
  if (state.syncStatus === 'pending' || state.syncStatus === 'error') {
    banner.className = 'status-banner' + (state.syncStatus === 'error' ? ' error' : '');
    banner.innerHTML = '<strong>Alterações pendentes neste aparelho.</strong> ' +
      escapeHtml(error ? friendlyError(error) : 'Elas serão enviadas quando a sincronização funcionar.') +
      '<div class="banner-actions"><button type="button" class="btn small" data-action="retry-sync">Tentar novamente</button></div>';
    banner.hidden = false;
    return;
  }
  banner.hidden = true;
  banner.innerHTML = '';
}

/* ---------- Domínio ---------- */

function sorted(list) {
  return [...list].sort((a, b) => (a.ordem - b.ordem) || String(a.nome).localeCompare(String(b.nome), 'pt-BR'));
}
function concursoById(id) { return state.data.concursos.find((c) => c.id === id) || null; }
function disciplinaById(id) { return state.data.disciplinas.find((d) => d.id === id) || null; }
function topicoById(id) { return state.data.topicos.find((t) => t.id === id) || null; }
function disciplinasDoConcurso(concursoId) {
  return sorted(state.data.disciplinas.filter((d) => d.concursoId === concursoId));
}
function topicosDaDisciplina(disciplinaId) {
  return sorted(state.data.topicos.filter((t) => t.disciplinaId === disciplinaId));
}
function topicosDoConcurso(concursoId) {
  const ids = new Set(disciplinasDoConcurso(concursoId).map((d) => d.id));
  return state.data.topicos.filter((t) => ids.has(t.disciplinaId));
}

/* Estrutura da planilha: Bloco -> Disciplina / Projeto -> Módulo / Tópico. */
const BLOCOS_SUGERIDOS = ['Conhecimentos Gerais', 'Conhecimentos Específicos'];
const DISCIPLINAS_SUGERIDAS = ['Língua Portuguesa', 'Matemática', 'Raciocínio Lógico',
  'Informática', 'Direito Administrativo', 'Direito Constitucional', 'Legislação'];
function blocosDoConcurso(concursoId) {
  const vistos = [];
  disciplinasDoConcurso(concursoId).forEach((d) => {
    const bloco = (d.bloco || '').trim() || 'Sem bloco';
    if (!vistos.includes(bloco)) vistos.push(bloco);
  });
  return vistos;
}
function disciplinasPorBloco(concursoId) {
  return blocosDoConcurso(concursoId).map((bloco) => ({
    bloco,
    disciplinas: disciplinasDoConcurso(concursoId)
      .filter((d) => ((d.bloco || '').trim() || 'Sem bloco') === bloco)
  }));
}
/* Escolhe uma disciplina existente ou cria bloco + disciplina na hora. */
function resolverDisciplina(concursoId, bloco, nomeDisciplina) {
  const nome = String(nomeDisciplina || '').trim();
  if (!concursoId || !nome) return null;
  const existente = disciplinasDoConcurso(concursoId)
    .find((d) => d.nome.trim().toLowerCase() === nome.toLowerCase());
  if (existente) {
    if (String(bloco || '').trim()) existente.bloco = String(bloco).trim();
    existente.updatedAt = new Date().toISOString();
    return existente;
  }
  const disciplina = {
    id: makeId(), concursoId, nome, bloco: String(bloco || '').trim(),
    ordem: disciplinasDoConcurso(concursoId).length,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
  };
  state.data.disciplinas.push(disciplina);
  return disciplina;
}
function concursoAtual() {
  return concursoById(state.concursoId) || (state.data.concursos.length ? sorted(state.data.concursos)[0] : null);
}

/* Métricas de planejamento (as mesmas da planilha). */
function metricas(topicos) {
  const total = topicos.length;
  const porStatus = { pendente: 0, andamento: 0, finalizado: 0, revisao: 0 };
  let teoria = 0, questoes = 0, acertos = 0;
  topicos.forEach((t) => {
    porStatus[t.status] = (porStatus[t.status] || 0) + 1;
    if (t.teoriaLida) teoria += 1;
    questoes += t.questoesFeitas || 0;
    acertos += t.questoesAcertos || 0;
  });
  const concluidos = porStatus.finalizado + porStatus.revisao;
  return {
    total, porStatus, teoria, questoes, acertos,
    progresso: total ? Math.round((concluidos / total) * 100) : 0,
    pctAcertos: questoes ? Math.round((acertos / questoes) * 100) : null
  };
}

function agendarRevisoes(topico, baseISO) {
  const base = baseISO || todayISO();
  topico.revisoes = REVISAO_DIAS.map((dias) => ({ dias, data: addDaysISO(base, dias), concluidaEm: null }));
}

function revisoesPendentes() {
  const hoje = todayISO();
  const lista = [];
  state.data.topicos.forEach((t) => {
    (t.revisoes || []).forEach((r) => {
      if (!r.concluidaEm && r.data <= hoje) {
        const disc = disciplinaById(t.disciplinaId);
        lista.push({ topico: t, revisao: r, disciplina: disc, concurso: disc ? concursoById(disc.concursoId) : null, atraso: daysBetween(r.data, hoje) });
      }
    });
  });
  return lista.sort((a, b) => a.revisao.data.localeCompare(b.revisao.data));
}

function proximasRevisoes(limite) {
  const hoje = todayISO();
  const lista = [];
  state.data.topicos.forEach((t) => {
    (t.revisoes || []).forEach((r) => {
      if (!r.concluidaEm && r.data > hoje) {
        const disc = disciplinaById(t.disciplinaId);
        lista.push({ topico: t, revisao: r, disciplina: disc, concurso: disc ? concursoById(disc.concursoId) : null });
      }
    });
  });
  return lista.sort((a, b) => a.revisao.data.localeCompare(b.revisao.data)).slice(0, limite || 5);
}

function rumoAlerts() {
  const hoje = todayISO();
  return revisoesPendentes().slice(0, 4).map((item) => ({
    key: 'revisao-' + item.topico.id + '-' + item.revisao.dias + '-' + item.revisao.data + '-' + hoje,
    title: 'Revisão de estudos',
    body: (item.atraso > 0 ? 'Revisão vencida há ' + item.atraso + ' dia(s): ' : 'Revisão de hoje: ') +
      item.topico.nome + (item.disciplina ? ' (' + item.disciplina.nome + ')' : '') +
      ' — ciclo de ' + (REVISAO_LABEL[item.revisao.dias] || item.revisao.dias + ' dias') + '.'
  }));
}

function setStatusTopico(topico, novoStatus) {
  const anterior = topico.status;
  topico.status = novoStatus;
  if (novoStatus === 'andamento' && !topico.dataInicio) topico.dataInicio = todayISO();
  if ((novoStatus === 'finalizado' || novoStatus === 'revisao') && anterior !== 'finalizado' && anterior !== 'revisao') {
    if (!topico.dataInicio) topico.dataInicio = todayISO();
    topico.dataFim = todayISO();
    agendarRevisoes(topico, todayISO());
    showToast('Tópico concluído. Revisões agendadas: 24h, 7 dias e 30 dias.');
  }
  if (novoStatus === 'pendente') {
    topico.revisoes = [];
    topico.dataFim = null;
  }
  topico.updatedAt = new Date().toISOString();
}

/* Importa um plano (concurso + disciplinas + tópicos) no formato de pacote. */
function importarPlano(plano) {
  if (!plano || typeof plano !== 'object' || !plano.concurso || !Array.isArray(plano.disciplinas)) {
    throw new Error('formato');
  }
  const agora = new Date().toISOString();
  const concurso = {
    id: makeId(),
    nome: String(plano.concurso.nome || 'Concurso importado'),
    orgao: String(plano.concurso.orgao || ''),
    cargo: String(plano.concurso.cargo || ''),
    edital: String(plano.concurso.edital || ''),
    dataProva: plano.concurso.dataProva || '',
    observacoes: String(plano.concurso.observacoes || ''),
    ordem: state.data.concursos.length,
    createdAt: agora, updatedAt: agora
  };
  state.data.concursos.push(concurso);
  let qtdTopicos = 0;
  plano.disciplinas.forEach((d, di) => {
    const disciplina = {
      id: makeId(), concursoId: concurso.id,
      nome: String(d.nome || 'Disciplina'), bloco: String(d.bloco || ''),
      ordem: di, createdAt: agora, updatedAt: agora
    };
    state.data.disciplinas.push(disciplina);
    (Array.isArray(d.topicos) ? d.topicos : []).forEach((t, ti) => {
      state.data.topicos.push(normalizeData({ topicos: [{
        id: makeId(), disciplinaId: disciplina.id,
        nome: String(t.nome || 'Tópico'), assunto: String(t.assunto || ''),
        status: STATUS[t.status] ? t.status : 'pendente',
        teoriaLida: Boolean(t.teoriaLida),
        questoesFeitas: toInt(t.questoesFeitas),
        questoesAcertos: toInt(t.questoesAcertos),
        dataInicio: t.dataInicio || '', dataFim: t.dataFim || '',
        anotacoes: String(t.anotacoes || ''), revisoes: Array.isArray(t.revisoes) ? t.revisoes : [],
        ordem: ti, createdAt: agora, updatedAt: agora
      }] }).topicos[0]);
      qtdTopicos += 1;
    });
  });
  state.concursoId = concurso.id;
  return { concurso, qtdTopicos, qtdDisciplinas: plano.disciplinas.length };
}


/* Plano de exemplo (parte da planilha do IFAP, concurso encerrado).
   Só entra se a pessoa tocar em "Carregar plano de exemplo"; a primeira
   abertura do aplicativo é vazia. */
const PLANO_EXEMPLO_IFAP = {
  "tipo": "plano-concurso",
  "versao": 1,
  "concurso": {
    "nome": "Exemplo — IFAP Analista de TI (concurso encerrado)",
    "orgao": "IFAP",
    "cargo": "Analista de Tecnologia da Informação (COD 01)",
    "edital": "Edital Nº 02/2026 TAES - IFAP",
    "observacoes": "Plano de exemplo com parte da planilha de estudos do IFAP. Este concurso já passou; use como modelo de estrutura e métricas, e exclua quando quiser."
  },
  "disciplinas": [
    {
      "nome": "Língua Portuguesa",
      "bloco": "Conhecimentos Gerais",
      "topicos": [
        {
          "nome": "Leitura e Texto",
          "assunto": "Compreensão, interpretação de textos, tipos e gêneros textuais e intertextualidade",
          "status": "andamento",
          "teoriaLida": true,
          "questoesFeitas": 0,
          "questoesAcertos": 0
        },
        {
          "nome": "Textualidade e Coesão",
          "assunto": "Coesão, coerência, semântica, lexicologia, denotação, conotação e figuras de linguagem",
          "status": "andamento",
          "teoriaLida": true,
          "questoesFeitas": 0,
          "questoesAcertos": 0
        },
        {
          "nome": "Processos Argumentativos",
          "assunto": "Argumentação consistente e falaciosa, citação, opinião, analogia e exemplificação",
          "status": "andamento",
          "teoriaLida": true,
          "questoesFeitas": 0,
          "questoesAcertos": 0
        },
        {
          "nome": "Morfossintaxe e Ortografia",
          "assunto": "Emprego das classes de palavras, regência, concordância, crase, colocação pronominal e pontuação",
          "status": "andamento",
          "teoriaLida": true,
          "questoesFeitas": 0,
          "questoesAcertos": 0
        }
      ]
    },
    {
      "nome": "Legislação e Direito Administrativo",
      "bloco": "Conhecimentos Gerais",
      "topicos": [
        {
          "nome": "Constituição Federal / Servidores",
          "assunto": "CF/88 Arts. 37 a 41, Lei 8.112/1990 (RJU) e Processo Adm. Federal (Lei 9.784/1999)",
          "status": "pendente",
          "teoriaLida": false,
          "questoesFeitas": 0,
          "questoesAcertos": 0
        },
        {
          "nome": "Legislação Específica da Educação",
          "assunto": "Criação dos IFs (Lei 11.892/2008), Plano de Carreiras TAE (Lei 11.091/2005) e Código de Ética (Dec. 1.171/1994)",
          "status": "pendente",
          "teoriaLida": false,
          "questoesFeitas": 0,
          "questoesAcertos": 0
        },
        {
          "nome": "Direito Administrativo Geral",
          "assunto": "Princípios, Atos Administrativos, Poderes Administrativos e Responsabilidade Civil do Estado",
          "status": "pendente",
          "teoriaLida": false,
          "questoesFeitas": 0,
          "questoesAcertos": 0
        },
        {
          "nome": "Licitações e Improbidade",
          "assunto": "Nova Lei de Licitações e Contratos (Lei 14.133/2021) e Improbidade Administrativa (Lei 8.429/1992 e 14.230/2021)",
          "status": "pendente",
          "teoriaLida": false,
          "questoesFeitas": 0,
          "questoesAcertos": 0
        }
      ]
    },
    {
      "nome": "Engenharia e Desenvolvimento de Software",
      "bloco": "Conhecimentos Específicos",
      "topicos": [
        {
          "nome": "Ciclo de Vida e Requisitos",
          "assunto": "Ciclo de vida de software, engenharia de requisitos, elicitação, especificação, validação e gerenciamento",
          "status": "pendente",
          "teoriaLida": false,
          "questoesFeitas": 0,
          "questoesAcertos": 0
        },
        {
          "nome": "Metodologias Ágeis",
          "assunto": "Scrum, Kanban, Extreme Programming (XP), Lean, Design Thinking e desenvolvimento iterativo/incremental",
          "status": "pendente",
          "teoriaLida": false,
          "questoesFeitas": 0,
          "questoesAcertos": 0
        },
        {
          "nome": "POO, SOLID e Clean Code",
          "assunto": "Programação orientada a objetos, princípios SOLID, Clean Code, Design Patterns e UML",
          "status": "pendente",
          "teoriaLida": false,
          "questoesFeitas": 0,
          "questoesAcertos": 0
        },
        {
          "nome": "Arquitetura e Versionamento",
          "assunto": "Arquitetura em camadas, microsserviços, Git, GitLab, merge requests, revisão de código e Metodologia de Ponto de Função",
          "status": "pendente",
          "teoriaLida": false,
          "questoesFeitas": 0,
          "questoesAcertos": 0
        }
      ]
    },
    {
      "nome": "Desenvolvimento Web e APIs (Python/Django)",
      "bloco": "Conhecimentos Específicos",
      "topicos": [
        {
          "nome": "Linguagem Python e Estruturas",
          "assunto": "Sintaxe Python, tipos de dados, POO, ambientes virtuais e gerenciamento de dependências",
          "status": "pendente",
          "teoriaLida": false,
          "questoesFeitas": 0,
          "questoesAcertos": 0
        },
        {
          "nome": "Framework Django",
          "assunto": "Arquitetura MVT, Models, Views, Templates, Django ORM, QuerySets, Migrations, Signals e Cache",
          "status": "pendente",
          "teoriaLida": false,
          "questoesFeitas": 0,
          "questoesAcertos": 0
        },
        {
          "nome": "APIs RESTful com Django",
          "assunto": "Django REST Framework (DRF), Serializers, ViewSets, Routers, Django Ninja, Pydantic e OpenAPI",
          "status": "pendente",
          "teoriaLida": false,
          "questoesFeitas": 0,
          "questoesAcertos": 0
        },
        {
          "nome": "Outros Frameworks Backend",
          "assunto": "Flask, Node.js, tarefas assíncronas (Celery) e desenvolvimento de microserviços",
          "status": "pendente",
          "teoriaLida": false,
          "questoesFeitas": 0,
          "questoesAcertos": 0
        }
      ]
    },
    {
      "nome": "Desenvolvimento Frontend e UX",
      "bloco": "Conhecimentos Específicos",
      "topicos": [
        {
          "nome": "Fundamentos Frontend",
          "assunto": "HTML5, CSS3, JavaScript moderno (ES6+), TypeScript e requisições assíncronas (Ajax/Fetch)",
          "status": "pendente",
          "teoriaLida": false,
          "questoesFeitas": 0,
          "questoesAcertos": 0
        },
        {
          "nome": "React e SPAs",
          "assunto": "React.js, componentes, estado (State), props, integração com APIs, SPAs, PWAs e WebSockets",
          "status": "pendente",
          "teoriaLida": false,
          "questoesFeitas": 0,
          "questoesAcertos": 0
        },
        {
          "nome": "UX, UI e Acessibilidade",
          "assunto": "Usabilidade, User Experience (UX), arquitetura da informação, responsividade, acessibilidade web e CORS",
          "status": "pendente",
          "teoriaLida": false,
          "questoesFeitas": 0,
          "questoesAcertos": 0
        }
      ]
    }
  ]
};

/* ---------- Telas ---------- */

function badgeStatus(status) {
  return '<span class="badge st-' + status + '">' + STATUS[status] + '</span>';
}
function progressBar(pct) {
  return '<div class="progress" role="progressbar" aria-valuenow="' + pct + '" aria-valuemin="0" aria-valuemax="100"><div style="width:' + pct + '%"></div></div>';
}
function pctAcertosTexto(m) {
  return m.pctAcertos == null ? '—' : m.pctAcertos + '%';
}

function renderHome() {
  const concurso = concursoAtual();
  if (!concurso) {
    return '<section class="hero"><h2>Bem-vindo ao Rumo à Aprovação</h2>' +
      '<p>Primeiro passo: cadastre o concurso que você vai prestar e alimente o plano na estrutura da planilha: Bloco, Disciplina / Projeto, Módulo / Tópico e Assunto Detalhado do Edital, do seu jeito. ' +
      'Cada assunto já nasce com as métricas de planejamento: status, teoria, questões, % de acertos e revisões.</p>' +
      '<div class="form-actions"><button type="button" class="btn light" data-action="new-concurso">Cadastrar meu concurso</button>' +
      '<button type="button" class="btn secondary" data-action="load-example">Ver plano de exemplo</button></div></section>' +
      '<section class="card"><h3>Como funciona</h3>' +
      '<p class="muted">Bloco → Disciplina / Projeto → Módulo / Tópico → Assunto Detalhado do Edital. Bloco e disciplina são criados por você, porque nem todos os concursos são iguais. Você marca cada tópico como pendente, em andamento, finalizado ou em revisão; ' +
      'ao finalizar, o aplicativo agenda as revisões de 24h, 7 dias e 30 dias e avisa no dia.</p></section>';
  }
  const topicos = topicosDoConcurso(concurso.id);
  const m = metricas(topicos);
  const pendentesRev = revisoesPendentes().filter((i) => i.concurso && i.concurso.id === concurso.id);
  const proximos = [
    ...topicos.filter((t) => t.status === 'andamento'),
    ...topicos.filter((t) => t.status === 'pendente')
  ].slice(0, 5);
  let html = '<section class="hero"><p class="mini" style="color:#bfdbfe">' + escapeHtml(concurso.edital || concurso.orgao || 'Concurso') + '</p>' +
    '<h2>' + escapeHtml(concurso.nome) + '</h2>' +
    (concurso.cargo ? '<p>' + escapeHtml(concurso.cargo) + '</p>' : '') +
    '<div class="hero-balance">' + m.progresso + '% concluído</div>' + progressBar(m.progresso) +
    '<div class="stat-inline">' +
    '<div><strong>' + m.total + '</strong><span>tópicos</span></div>' +
    '<div><strong>' + m.porStatus.andamento + '</strong><span>em andamento</span></div>' +
    '<div><strong>' + m.porStatus.pendente + '</strong><span>pendentes</span></div>' +
    '<div><strong>' + m.questoes + '</strong><span>questões</span></div>' +
    '<div><strong>' + pctAcertosTexto(m) + '</strong><span>de acertos</span></div>' +
    '</div></section>';

  if (pendentesRev.length) {
    html += '<section class="card alert-card' + (pendentesRev.some((i) => i.atraso > 0) ? ' overdue' : '') + '">' +
      '<h3>Revisões de hoje: ' + pendentesRev.length + '</h3>' +
      pendentesRev.slice(0, 3).map((i) => '<p class="mini">' + escapeHtml(i.topico.nome) +
        ' · ciclo de ' + (REVISAO_LABEL[i.revisao.dias] || i.revisao.dias + ' dias') +
        (i.atraso > 0 ? ' · vencida há ' + i.atraso + ' dia(s)' : ' · hoje') + '</p>').join('') +
      '<div class="form-actions"><button type="button" class="btn small" data-action="goto-revisoes">Fazer revisões</button></div></section>';
  }

  html += '<div class="section-title"><h2>Próximos tópicos</h2><p>Em andamento primeiro, depois os pendentes na ordem do plano.</p></div>';
  if (!proximos.length) {
    html += '<section class="empty"><strong>Nada pendente por aqui.</strong>' +
      (m.total ? 'Todos os tópicos estão finalizados ou em revisão. Parabéns!' : 'Cadastre bloco, disciplina e tópicos na aba Concursos.') + '</section>';
  } else {
    html += proximos.map((t) => topicoCard(t, true)).join('');
  }
  html += '<div class="form-actions"><button type="button" class="btn secondary" data-action="goto-concursos">Ver plano completo</button></div>';
  return html;
}

function topicoCard(t, compacto) {
  const disc = disciplinaById(t.disciplinaId);
  const pct = t.questoesFeitas ? Math.round((t.questoesAcertos / t.questoesFeitas) * 100) : null;
  const revPend = (t.revisoes || []).filter((r) => !r.concluidaEm);
  let meta = [];
  if (disc) meta.push(escapeHtml((disc.bloco ? disc.bloco + ' › ' : '') + disc.nome));
  meta.push(t.teoriaLida ? 'Teoria lida ✓' : 'Teoria não lida');
  meta.push(t.questoesFeitas + ' questão(ões)' + (pct == null ? '' : ' · ' + pct + '% de acertos'));
  if (t.dataInicio) meta.push('Início ' + formatDate(t.dataInicio));
  if (t.dataFim) meta.push('Fim ' + formatDate(t.dataFim));
  if (revPend.length) meta.push('Próxima revisão ' + formatDate(revPend[0].data) + ' (' + (REVISAO_LABEL[revPend[0].dias] || revPend[0].dias + 'd') + ')');
  let html = '<article class="card record-card"><div class="record-head"><h3>' + escapeHtml(t.nome) + '</h3>' + badgeStatus(t.status) + '</div>';
  if (t.assunto) html += '<p class="record-meta"><strong>Assunto Detalhado do Edital:</strong> ' + escapeHtml(t.assunto) + '</p>';
  html += '<p class="mini">' + meta.join(' · ') + '</p>';
  if (t.anotacoes && !compacto) html += '<p class="mini">📝 ' + escapeHtml(t.anotacoes) + '</p>';
  html += '<div class="status-row" role="group" aria-label="Status do tópico">' +
    Object.keys(STATUS).map((s) =>
      '<button type="button" class="status-chip' + (t.status === s ? ' sel-' + s : '') +
      '" data-action="set-status" data-id="' + t.id + '" data-status="' + s + '" aria-pressed="' + (t.status === s) + '">' +
      STATUS[s] + '</button>').join('') + '</div>';
  html += '<div class="topic-actions">' +
    '<button type="button" class="btn small secondary" data-action="edit-topico" data-id="' + t.id + '">Editar métricas</button>' +
    '<button type="button" class="btn small ghost" data-action="move-topico" data-id="' + t.id + '" data-dir="-1" aria-label="Subir tópico">↑</button>' +
    '<button type="button" class="btn small ghost" data-action="move-topico" data-id="' + t.id + '" data-dir="1" aria-label="Descer tópico">↓</button>' +
    '<button type="button" class="btn small danger" data-action="delete-topico" data-id="' + t.id + '">Excluir</button>' +
    '</div></article>';
  return html;
}

function renderConcursos() {
  const concursos = sorted(state.data.concursos);
  let html = '<div class="page-title"><h2>Concursos</h2><p>Cadastre o concurso e monte o plano como na planilha: Bloco → Disciplina / Projeto → Módulo / Tópico → Assunto Detalhado do Edital. Você cria bloco e disciplina do seu jeito; o aplicativo controla o progresso.</p></div>' +
    '<div class="form-actions"><button type="button" class="btn" data-action="new-concurso">Novo concurso</button>' +
    '<button type="button" class="btn secondary" data-action="load-example">Plano de exemplo (IFAP)</button></div>';
  if (!concursos.length) {
    return html + '<section class="empty"><strong>Nenhum concurso cadastrado.</strong>Comece pelo botão Novo concurso ou carregue o plano de exemplo para ver a estrutura.</section>';
  }
  html += concursos.map((c) => {
    const m = metricas(topicosDoConcurso(c.id));
    const ativo = concursoAtual() && concursoAtual().id === c.id;
    return '<article class="card record-card"><div class="record-head"><h3>' + escapeHtml(c.nome) + '</h3>' +
      (ativo ? '<span class="badge st-revisao">Atual</span>' : '') + '</div>' +
      '<p class="mini">' + [c.orgao, c.cargo, c.edital, c.dataProva ? 'Prova ' + formatDate(c.dataProva) : '']
        .filter(Boolean).map(escapeHtml).join(' · ') + '</p>' +
      '<p class="mini">' + m.total + ' tópico(s) · ' + m.progresso + '% concluído · ' + m.questoes + ' questões · ' + pctAcertosTexto(m) + ' de acertos</p>' +
      progressBar(m.progresso) +
      '<div class="topic-actions">' +
      '<button type="button" class="btn small" data-action="open-concurso" data-id="' + c.id + '">Abrir plano</button>' +
      '<button type="button" class="btn small secondary" data-action="edit-concurso" data-id="' + c.id + '">Editar</button>' +
      '<button type="button" class="btn small danger" data-action="delete-concurso" data-id="' + c.id + '">Excluir</button>' +
      '</div></article>';
  }).join('');

  const concurso = concursoAtual();
  if (concurso) html += renderPlano(concurso);
  return html;
}

function renderPlano(concurso) {
  const disciplinas = disciplinasDoConcurso(concurso.id);
  let html = '<div class="section-title"><h2>Plano: ' + escapeHtml(concurso.nome) + '</h2>' +
    '<p>Organizado como na planilha: <strong>Bloco → Disciplina / Projeto → Módulo / Tópico → Assunto Detalhado do Edital</strong>. ' +
    'Toque numa disciplina para abrir os tópicos. Status se troca com um toque no próprio tópico.</p></div>' +
    '<div class="filter-row">' +
    ['todos', 'pendente', 'andamento', 'finalizado', 'revisao'].map((f) =>
      '<button type="button" class="tag' + (state.statusFilter === f ? ' selected' : '') +
      '" data-action="filter-status" data-filter="' + f + '">' + (f === 'todos' ? 'Todos' : STATUS[f]) + '</button>').join('') +
    '</div>' +
    '<input id="topicoSearch" class="search-input" type="search" placeholder="Buscar bloco, disciplina, tópico ou assunto…" value="' + escapeHtml(state.search) + '" aria-label="Buscar no plano">' +
    '<div class="form-actions"><button type="button" class="btn" data-action="new-assunto" data-id="' + concurso.id + '">Novo assunto</button>' +
    '<button type="button" class="btn secondary" data-action="new-disciplina" data-id="' + concurso.id + '">Nova disciplina</button></div>';
  if (!disciplinas.length) {
    return html + '<section class="empty"><strong>Sem disciplinas ainda.</strong>' +
      'Toque em Novo assunto e crie na hora o Bloco e a Disciplina / Projeto — nem todos os concursos são iguais, então quem define é você.</section>';
  }
  const busca = state.search.trim().toLowerCase();
  html += disciplinasPorBloco(concurso.id).map((grupo) => {
    const topicosBloco = grupo.disciplinas.flatMap((d) => topicosDaDisciplina(d.id));
    const mb = metricas(topicosBloco);
    let secao = '<div class="bloco-head"><span class="bloco-label">Bloco</span><h3>' + escapeHtml(grupo.bloco) + '</h3>' +
      '<span class="mini">' + grupo.disciplinas.length + ' disciplina(s) · ' + mb.total + ' tópico(s) · ' + mb.progresso + '% concluído</span></div>';
    secao += grupo.disciplinas.map((d) => {
      const topicos = topicosDaDisciplina(d.id);
      const m = metricas(topicos);
      const aberta = state.expanded[d.id] !== false;
      let visiveis = topicos;
      if (state.statusFilter !== 'todos') visiveis = visiveis.filter((t) => t.status === state.statusFilter);
      if (busca) visiveis = visiveis.filter((t) =>
        ((d.bloco || '') + ' ' + d.nome + ' ' + t.nome + ' ' + t.assunto).toLowerCase().includes(busca));
      let blocoHtml = '<section class="card"><button type="button" class="disc-head" data-action="toggle-disciplina" data-id="' + d.id + '" aria-expanded="' + aberta + '">' +
        '<span><span class="bloco-label">Disciplina / Projeto</span><h3>' + escapeHtml(d.nome) + '</h3>' +
        '<span class="mini">' + m.total + ' tópico(s) · ' +
        (m.porStatus.finalizado + m.porStatus.revisao) + ' concluído(s) · ' + m.porStatus.andamento + ' em andamento · ' +
        m.questoes + ' questões · ' + pctAcertosTexto(m) + ' de acertos</span></span>' +
        '<span class="badge st-revisao">' + m.progresso + '%</span></button>' + progressBar(m.progresso);
      if (aberta) {
        blocoHtml += visiveis.length
          ? visiveis.map((t) => topicoCard(t, false)).join('')
          : '<p class="mini">Nenhum tópico' + (topicos.length ? ' neste filtro' : ' cadastrado nesta disciplina') + '.</p>';
        blocoHtml += '<div class="topic-actions">' +
          '<button type="button" class="btn small" data-action="new-topico" data-id="' + d.id + '">Novo módulo / tópico</button>' +
          '<button type="button" class="btn small secondary" data-action="edit-disciplina" data-id="' + d.id + '">Editar disciplina</button>' +
          '<button type="button" class="btn small ghost" data-action="move-disciplina" data-id="' + d.id + '" data-dir="-1" aria-label="Subir disciplina">↑</button>' +
          '<button type="button" class="btn small ghost" data-action="move-disciplina" data-id="' + d.id + '" data-dir="1" aria-label="Descer disciplina">↓</button>' +
          '<button type="button" class="btn small danger" data-action="delete-disciplina" data-id="' + d.id + '">Excluir disciplina</button>' +
          '</div>';
      }
      return blocoHtml + '</section>';
    }).join('');
    return secao;
  }).join('');
  return html;
}

function renderRevisoes() {
  const pendentes = revisoesPendentes();
  const proximas = proximasRevisoes(8);
  let html = '<div class="page-title"><h2>Revisões</h2><p>Ao finalizar um tópico, as revisões de 24h, 7 dias e 30 dias são agendadas automaticamente.</p></div>';
  html += '<div class="section-title"><h2>Para hoje e vencidas</h2></div>';
  if (!pendentes.length) {
    html += '<section class="empty"><strong>Nenhuma revisão pendente.</strong>Quando um ciclo vencer, ele aparece aqui e o aplicativo avisa.</section>';
  } else {
    html += pendentes.map((i) =>
      '<article class="card record-card ' + (i.atraso > 0 ? 'rev-overdue' : 'rev-due') + '">' +
      '<div class="record-head"><h3>' + escapeHtml(i.topico.nome) + '</h3>' +
      '<span class="badge ' + (i.atraso > 0 ? 'danger' : 'warning') + '">' +
      (i.atraso > 0 ? 'Vencida há ' + i.atraso + ' dia(s)' : 'Hoje') + '</span></div>' +
      '<p class="mini">' + escapeHtml(i.disciplina ? i.disciplina.nome : '') +
      (i.concurso ? ' · ' + escapeHtml(i.concurso.nome) : '') +
      ' · ciclo de ' + (REVISAO_LABEL[i.revisao.dias] || i.revisao.dias + ' dias') +
      ' · prevista para ' + formatDate(i.revisao.data) + '</p>' +
      '<div class="topic-actions"><button type="button" class="btn small" data-action="complete-revisao" data-id="' +
      i.topico.id + '" data-dias="' + i.revisao.dias + '">Concluir revisão</button>' +
      '<button type="button" class="btn small secondary" data-action="edit-topico" data-id="' + i.topico.id + '">Abrir tópico</button></div></article>'
    ).join('');
  }
  html += '<div class="section-title"><h2>Próximas revisões</h2></div>';
  html += proximas.length
    ? proximas.map((i) => '<article class="card record-card"><h3>' + escapeHtml(i.topico.nome) + '</h3>' +
      '<p class="mini">' + escapeHtml(i.disciplina ? i.disciplina.nome : '') + ' · ciclo de ' +
      (REVISAO_LABEL[i.revisao.dias] || i.revisao.dias + ' dias') + ' · ' + formatDate(i.revisao.data) +
      ' (em ' + daysBetween(todayISO(), i.revisao.data) + ' dia(s))</p></article>').join('')
    : '<section class="empty"><strong>Nada agendado.</strong>Finalize um tópico para gerar o ciclo de revisões.</section>';
  return html;
}

function renderRelatorios() {
  const concurso = concursoAtual();
  let html = '<div class="page-title"><h2>Relatórios</h2><p>Painel de progresso e métricas, como a aba Painel e Progresso da planilha.</p></div>';
  if (!concurso) {
    return html + '<section class="empty"><strong>Sem concurso cadastrado.</strong>Cadastre um concurso para ver o painel.</section>';
  }
  if (state.data.concursos.length > 1) {
    html += '<div class="filter-row">' + sorted(state.data.concursos).map((c) =>
      '<button type="button" class="tag' + (c.id === concurso.id ? ' selected' : '') +
      '" data-action="open-concurso" data-id="' + c.id + '">' + escapeHtml(c.nome) + '</button>').join('') + '</div>';
  }
  const topicos = topicosDoConcurso(concurso.id);
  const m = metricas(topicos);
  html += '<section class="card"><h3>' + escapeHtml(concurso.nome) + '</h3>' +
    '<div class="report-summary">' +
    '<div class="stat-card"><strong>' + m.total + '</strong><span>Total de tópicos</span></div>' +
    '<div class="stat-card"><strong>' + (m.porStatus.finalizado + m.porStatus.revisao) + '</strong><span>Concluídos</span></div>' +
    '<div class="stat-card"><strong>' + m.porStatus.andamento + '</strong><span>Em andamento</span></div>' +
    '<div class="stat-card"><strong>' + m.porStatus.pendente + '</strong><span>Pendentes</span></div>' +
    '<div class="stat-card"><strong>' + m.progresso + '%</strong><span>Progresso geral</span></div>' +
    '<div class="stat-card"><strong>' + m.teoria + '/' + m.total + '</strong><span>Teoria lida</span></div>' +
    '<div class="stat-card"><strong>' + m.questoes + '</strong><span>Questões feitas</span></div>' +
    '<div class="stat-card"><strong>' + pctAcertosTexto(m) + '</strong><span>% de acertos médio</span></div>' +
    '</div>' + progressBar(m.progresso) + '</section>';

  html += '<div class="section-title"><h2>Por Bloco → Disciplina / Projeto</h2>' +
    '<p>Mesma organização da planilha, com Módulo / Tópico e Assunto Detalhado do Edital.</p></div>';
  const disciplinas = disciplinasDoConcurso(concurso.id);
  html += disciplinas.length ? disciplinasPorBloco(concurso.id).map((grupo) => {
    const mb = metricas(grupo.disciplinas.flatMap((d) => topicosDaDisciplina(d.id)));
    let secao = '<div class="bloco-head"><span class="bloco-label">Bloco</span><h3>' + escapeHtml(grupo.bloco) + '</h3>' +
      '<span class="mini">' + mb.total + ' tópico(s) · ' + mb.progresso + '% concluído · ' +
      mb.questoes + ' questões · ' + pctAcertosTexto(mb) + ' de acertos</span></div>';
    secao += grupo.disciplinas.map((d) => {
      const topicosDisc = topicosDaDisciplina(d.id);
      const dm = metricas(topicosDisc);
      return '<article class="card record-card"><div class="record-head"><span><span class="bloco-label">Disciplina / Projeto</span>' +
        '<h3>' + escapeHtml(d.nome) + '</h3></span>' +
        '<span class="badge st-revisao">' + dm.progresso + '%</span></div>' +
        '<p class="mini">' + dm.total + ' tópico(s) · ' +
        (dm.porStatus.finalizado + dm.porStatus.revisao) + ' concluído(s) · ' + dm.porStatus.andamento +
        ' em andamento · ' + dm.porStatus.pendente + ' pendente(s) · teoria ' + dm.teoria + '/' + dm.total +
        ' · ' + dm.questoes + ' questões · ' + pctAcertosTexto(dm) + ' de acertos</p>' +
        progressBar(dm.progresso) +
        (topicosDisc.length ? '<ul class="report-topics">' + topicosDisc.map((t) =>
          '<li><strong>' + escapeHtml(t.nome) + '</strong> ' + badgeStatus(t.status) +
          (t.assunto ? '<br><span class="mini">Assunto Detalhado do Edital: ' + escapeHtml(t.assunto) + '</span>' : '') +
          '</li>').join('') + '</ul>' : '') +
        '</article>';
    }).join('');
    return secao;
  }).join('') : '<section class="empty"><strong>Sem disciplinas.</strong>Adicione disciplinas na aba Concursos.</section>';

  const fracos = topicos.filter((t) => t.questoesFeitas >= 5)
    .map((t) => ({ t, pct: Math.round((t.questoesAcertos / t.questoesFeitas) * 100) }))
    .sort((a, b) => a.pct - b.pct).slice(0, 5);
  if (fracos.length) {
    html += '<div class="section-title"><h2>Onde você mais erra</h2><p>Tópicos com pelo menos 5 questões, do menor % de acertos para o maior.</p></div>' +
      fracos.map(({ t, pct }) => '<article class="card record-card"><div class="record-head"><h3>' +
        escapeHtml(t.nome) + '</h3><span class="badge danger">' + pct + '%</span></div>' +
        '<p class="mini">' + escapeHtml(((disciplinaById(t.disciplinaId) || {}).bloco ? (disciplinaById(t.disciplinaId) || {}).bloco + ' › ' : '') + ((disciplinaById(t.disciplinaId) || {}).nome || '')) + ' · ' +
        t.questoesAcertos + ' de ' + t.questoesFeitas + ' questões</p></article>').join('');
  }
  return html;
}

function renderMore() {
  let html = '<div class="page-title"><h2>Mais</h2><p>Plano de exemplo, importação, aparência, notificações, sincronização e backup.</p></div>';

  html += '<section class="card"><h3>Plano de exemplo e importação</h3>' +
    '<p class="muted">O exemplo usa parte de uma planilha de estudos (IFAP, concurso já encerrado) só para mostrar a estrutura e as métricas. ' +
    'Ele entra como um concurso comum: você pode explorar e excluir quando quiser. Também dá para importar um plano em JSON ' +
    '(concurso, disciplinas e tópicos) para alimentar um edital novo de uma vez.</p>' +
    '<div class="form-actions">' +
    '<button type="button" class="btn secondary" data-action="load-example">Carregar plano de exemplo (IFAP)</button>' +
    '<button type="button" class="btn ghost" data-action="import-plan">Importar plano JSON</button>' +
    '<input id="importPlanFile" type="file" accept="application/json,.json" hidden>' +
    '</div></section>';

  if (typeof window !== 'undefined' && window.AppPrefs) html += window.AppPrefs.settingsHtml();

  const cfg = state.config || {};
  html += '<div class="section-title"><div><h2>Sincronização e backup</h2>' +
    '<p>Por padrão, os dados ficam só neste telefone e o aplicativo funciona sem conta e sem internet. A nuvem no GitHub é opcional.</p></div></div>' +
    '<section class="card"><h3>Nuvem (opcional)</h3>' +
    '<p class="notice">' + (cloudEnabled()
      ? 'Nuvem ativada: os dados também são salvos no repositório privado do GitHub.'
      : 'Dados salvos só neste telefone. Nada sai do aparelho.') + '</p>' +
    '<form id="settingsForm" class="form-grid settings-form">' +
    '<div class="field"><label><input type="checkbox" name="cloudEnabled" value="1"' +
    (cfg.cloudEnabled ? ' checked' : '') + '> Salvar também na nuvem (GitHub)</label>' +
    '<div class="hint">Desligado por padrão. Ao ativar, preencha os campos abaixo. Ao desativar, volta a salvar só neste telefone, sem apagar dados.</div></div>' +
    fieldHtml('owner', 'Usuário do GitHub (owner)', 'text', true, null, cfg.owner || '', 'Dono do repositório privado de dados.') +
    fieldHtml('repo', 'Repositório privado de dados', 'text', true, null, cfg.repo || 'rumo-a-aprovacao-dados', '') +
    fieldHtml('branch', 'Branch', 'text', false, null, cfg.branch || 'main', '') +
    fieldHtml('path', 'Arquivo de dados', 'text', false, null, cfg.path || 'dados.json', '') +
    fieldHtml('recorderName', 'Nome de quem registra neste aparelho', 'text', false, null, cfg.recorderName || '', '') +
    '<div class="field"><label for="field-token">Token fino do GitHub</label>' +
    '<input id="field-token" name="token" type="password" autocomplete="off" placeholder="' +
    (cfg.token ? 'Token já configurado — deixe vazio para manter' : 'Cole o token fino aqui') + '">' +
    '<div class="hint">Token fino com acesso somente ao repositório de dados e permissão Contents: Read and write. Nunca envie o token por mensagem.</div></div>' +
    '<div class="form-actions"><button type="submit" class="btn">Salvar configuração</button>' +
    (cfg.token ? '<button type="button" class="btn danger" data-action="remove-token">Remover token deste aparelho</button>' : '') +
    '</div></form></section>';

  html += '<section class="card"><h3>Backup em arquivo</h3>' +
    '<p class="muted">Exporte um JSON sem token para guardar fora do GitHub, ou importe um backup para substituir os dados atuais. ' +
    'Se os dados vivem só neste telefone, desinstalar o aplicativo ou limpar os dados do navegador pode apagá-los — o backup protege você.</p>' +
    '<div class="form-actions">' +
    '<button type="button" class="btn secondary" data-action="export">Exportar registros</button>' +
    '<button type="button" class="btn ghost" data-action="import">Importar backup</button>' +
    '<input id="importFile" type="file" accept="application/json,.json" hidden>' +
    '</div></section>';
  return html;
}

function navigate(view) {
  state.view = view;
  render();
  if (typeof window !== 'undefined') window.scrollTo({ top: 0 });
}

function render() {
  const app = el('app');
  if (!app) return;
  document.querySelectorAll('.bottom-nav button').forEach((button) => {
    button.classList.toggle('active', button.dataset.view === state.view);
  });
  if (state.view === 'concursos') app.innerHTML = renderConcursos();
  else if (state.view === 'revisoes') app.innerHTML = renderRevisoes();
  else if (state.view === 'relatorios') app.innerHTML = renderRelatorios();
  else if (state.view === 'more') app.innerHTML = renderMore();
  else app.innerHTML = renderHome();
  renderSyncButton();
  renderBanner();
}

/* ---------- Formulários ---------- */

function openModal(title, description, bodyHtml) {
  el('modalRoot').innerHTML =
    '<div class="modal-backdrop" data-action="backdrop"><div class="modal" role="dialog" aria-modal="true" aria-label="' + escapeHtml(title) + '">' +
    '<div class="modal-head"><div><h2>' + escapeHtml(title) + '</h2>' +
    (description ? '<p>' + escapeHtml(description) + '</p>' : '') + '</div>' +
    '<button type="button" class="close-button" data-action="close-modal" aria-label="Fechar">×</button></div>' +
    bodyHtml + '</div></div>';
  const first = el('modalRoot').querySelector('input, select, textarea, button:not(.close-button)');
  if (first && window.matchMedia && window.matchMedia('(pointer: fine)').matches) first.focus();
}

function closeModal() { el('modalRoot').innerHTML = ''; }

function formShell(formId, fieldsHtml, submitLabel, extraAttrs) {
  return '<form id="' + formId + '" class="form-grid" ' + (extraAttrs || '') + '>' + fieldsHtml +
    '<div class="form-actions"><button type="submit" class="btn">' + escapeHtml(submitLabel) + '</button>' +
    '<button type="button" class="btn ghost" data-action="close-modal">Cancelar</button></div></form>';
}

function fieldHtml(name, label, type, required, options, value, hint) {
  const id = 'field-' + name;
  let control;
  if (type === 'textarea') {
    control = '<textarea id="' + id + '" name="' + name + '"' + (required ? ' required' : '') + '>' + escapeHtml(value || '') + '</textarea>';
  } else if (type === 'select') {
    control = '<select id="' + id + '" name="' + name + '">' + (options || []).map((opt) => {
      const val = typeof opt === 'object' ? opt.value : opt;
      const lab = typeof opt === 'object' ? opt.label : opt;
      return '<option value="' + escapeHtml(val) + '"' + (String(value == null ? '' : value) === String(val) ? ' selected' : '') + '>' + escapeHtml(lab) + '</option>';
    }).join('') + '</select>';
  } else if (type === 'checkbox') {
    return '<div class="field"><label><input type="checkbox" name="' + name + '" value="1"' +
      (value ? ' checked' : '') + '> ' + escapeHtml(label) + '</label>' +
      (hint ? '<div class="hint">' + escapeHtml(hint) + '</div>' : '') + '</div>';
  } else {
    const step = type === 'number' ? ' step="1" min="0" inputmode="numeric"' : '';
    const lista = (type === 'text' && Array.isArray(options) && options.length)
      ? ' list="lista-' + name + '"' : '';
    control = '<input id="' + id + '" name="' + name + '" type="' + type + '"' + step + lista +
      ' value="' + escapeHtml(value == null ? '' : value) + '"' + (required ? ' required' : '') + '>' +
      (lista ? '<datalist id="lista-' + name + '">' + options.map((opt) =>
        '<option value="' + escapeHtml(opt) + '"></option>').join('') + '</datalist>' : '');
  }
  return '<div class="field"><label for="' + id + '">' + escapeHtml(label) + '</label>' + control +
    (hint ? '<div class="hint">' + escapeHtml(hint) + '</div>' : '') + '</div>';
}

function confirmDelete(title, description, action, id) {
  openModal(title, description,
    '<div class="form-actions"><button type="button" class="btn danger" data-action="' + action + '" data-id="' + id + '">Excluir</button>' +
    '<button type="button" class="btn ghost" data-action="close-modal">Cancelar</button></div>');
}

function openConcursoForm(concurso) {
  const c = concurso || {};
  openModal(concurso ? 'Editar concurso' : 'Novo concurso',
    'Depois de criar, adicione as disciplinas e tópicos do edital.',
    formShell('concursoForm',
      fieldHtml('nome', 'Nome do concurso', 'text', true, null, c.nome || '', 'Ex.: IFAP — Analista de TI') +
      fieldHtml('orgao', 'Órgão / banca', 'text', false, null, c.orgao || '', '') +
      fieldHtml('cargo', 'Cargo', 'text', false, null, c.cargo || '', '') +
      fieldHtml('edital', 'Edital', 'text', false, null, c.edital || '', 'Ex.: Edital Nº 02/2026') +
      fieldHtml('dataProva', 'Data da prova', 'date', false, null, c.dataProva || '', '') +
      fieldHtml('observacoes', 'Observações', 'textarea', false, null, c.observacoes || '', ''),
      concurso ? 'Salvar concurso' : 'Criar concurso',
      'data-id="' + (c.id || '') + '"'));
}

function openDisciplinaForm(concursoId, disciplina) {
  const d = disciplina || {};
  const blocos = [...new Set([...blocosDoConcurso(concursoId).filter((b) => b !== 'Sem bloco'),
    ...BLOCOS_SUGERIDOS])];
  openModal(disciplina ? 'Editar disciplina' : 'Nova disciplina',
    'Como na planilha: primeiro o Bloco, depois a Disciplina / Projeto. Você cria os dois do seu jeito — as sugestões são opcionais.',
    formShell('disciplinaForm',
      fieldHtml('bloco', 'Bloco', 'text', false, blocos, d.bloco || '',
        'Ex.: Conhecimentos Gerais ou Conhecimentos Específicos. Escreva um novo se o seu concurso for diferente.') +
      fieldHtml('nome', 'Disciplina / Projeto', 'text', true, DISCIPLINAS_SUGERIDAS, d.nome || '',
        'Ex.: Língua Portuguesa. Nem todos os concursos são iguais: crie a disciplina que o seu edital pede.'),
      disciplina ? 'Salvar disciplina' : 'Criar disciplina',
      'data-id="' + (d.id || '') + '" data-concurso="' + concursoId + '"'));
}

function openTopicoForm(disciplinaId, topico, concursoId) {
  const t = topico || {};
  const discAtual = disciplinaId ? disciplinaById(disciplinaId) : null;
  const concurso = concursoId || (discAtual && discAtual.concursoId) ||
    (concursoAtual() && concursoAtual().id);
  const pct = t.questoesFeitas ? Math.round((t.questoesAcertos / t.questoesFeitas) * 100) : null;
  const blocos = [...new Set([...blocosDoConcurso(concurso).filter((b) => b !== 'Sem bloco'),
    ...BLOCOS_SUGERIDOS])];
  const nomesDisc = [...new Set([...disciplinasDoConcurso(concurso).map((d) => d.nome),
    ...DISCIPLINAS_SUGERIDAS])];
  openModal(topico ? 'Editar tópico e métricas' : 'Novo assunto',
    'Na ordem da planilha: Bloco → Disciplina / Projeto → Módulo / Tópico → Assunto Detalhado do Edital. ' +
    'Escolha um bloco/disciplina existente ou escreva um novo: ele é criado na hora, sem sair daqui. ' +
    'Todo assunto tem as métricas de planejamento: status, teoria, questões, % de acertos, datas, revisões e anotações.',
    formShell('topicoForm',
      fieldHtml('bloco', 'Bloco', 'text', false, blocos, discAtual ? discAtual.bloco || '' : '',
        'Ex.: Conhecimentos Gerais ou Conhecimentos Específicos — ou crie o bloco do seu concurso.') +
      fieldHtml('disciplina', 'Disciplina / Projeto', 'text', true, nomesDisc, discAtual ? discAtual.nome : '',
        'Escolha uma existente ou escreva uma nova para criar agora.') +
      fieldHtml('nome', 'Módulo / Tópico', 'text', true, null, t.nome || '', 'Ex.: Leitura e Texto') +
      fieldHtml('assunto', 'Assunto Detalhado do Edital', 'textarea', false, null, t.assunto || '', '') +
      fieldHtml('status', 'Status', 'select', false,
        Object.keys(STATUS).map((st) => ({ value: st, label: STATUS[st] })), t.status || 'pendente',
        'Ao salvar como Finalizado ou Em revisão pela primeira vez, as revisões de 24h, 7d e 30d são agendadas.') +
      fieldHtml('teoriaLida', 'Teoria lida', 'checkbox', false, null, Boolean(t.teoriaLida), '') +
      fieldHtml('questoesFeitas', 'Quantidade de questões feitas', 'number', false, null, t.questoesFeitas || 0, '') +
      fieldHtml('questoesAcertos', 'Questões acertadas', 'number', false, null, t.questoesAcertos || 0,
        pct == null ? 'O % de acertos é calculado automaticamente.' : 'Hoje: ' + pct + '% de acertos.') +
      fieldHtml('dataInicio', 'Data de início', 'date', false, null, t.dataInicio || '', '') +
      fieldHtml('dataFim', 'Data de fim', 'date', false, null, t.dataFim || '', '') +
      fieldHtml('anotacoes', 'Anotações / fonte de referência', 'textarea', false, null, t.anotacoes || '', ''),
      topico ? 'Salvar tópico' : 'Criar assunto',
      'data-id="' + (t.id || '') + '" data-disciplina="' + (disciplinaId || '') +
      '" data-concurso="' + (concurso || '') + '"'));
}

function moveItem(list, id, dir) {
  const ordenada = sorted(list);
  const idx = ordenada.findIndex((i) => i.id === id);
  const alvo = idx + dir;
  if (idx < 0 || alvo < 0 || alvo >= ordenada.length) return false;
  const a = ordenada[idx], b = ordenada[alvo];
  const tmp = a.ordem; a.ordem = b.ordem; b.ordem = tmp;
  if (a.ordem === b.ordem) { a.ordem = alvo; b.ordem = idx; }
  return true;
}

/* ---------- Ações ---------- */

function handleAction(action, target) {
  const id = target.dataset.id;
  if (typeof window !== 'undefined' && window.AppPrefs && window.AppPrefs.handleAction(action, target)) return;
  switch (action) {
    case 'backdrop':
    case 'close-modal': closeModal(); break;
    case 'conflict-server': resolveConflictUseServer(); break;
    case 'conflict-local': resolveConflictKeepLocal(); break;
    case 'retry-sync':
      if (state.pending) saveRemote(false); else loadRemote({ force: true });
      break;
    case 'goto-concursos': navigate('concursos'); break;
    case 'goto-revisoes': navigate('revisoes'); break;
    case 'new-concurso': openConcursoForm(null); break;
    case 'edit-concurso': { const c = concursoById(id); if (c) openConcursoForm(c); break; }
    case 'open-concurso':
      state.concursoId = id;
      if (state.view !== 'concursos' && state.view !== 'relatorios') navigate('concursos'); else render();
      break;
    case 'delete-concurso': {
      const c = concursoById(id);
      if (c) confirmDelete('Excluir concurso?',
        '"' + c.nome + '" e todas as disciplinas, tópicos e revisões dele serão apagados.',
        'confirm-delete-concurso', id);
      break;
    }
    case 'confirm-delete-concurso': {
      const discIds = new Set(disciplinasDoConcurso(id).map((d) => d.id));
      state.data.topicos = state.data.topicos.filter((t) => !discIds.has(t.disciplinaId));
      state.data.disciplinas = state.data.disciplinas.filter((d) => d.concursoId !== id);
      state.data.concursos = state.data.concursos.filter((c) => c.id !== id);
      if (state.concursoId === id) {
        state.concursoId = state.data.concursos.length ? sorted(state.data.concursos)[0].id : null;
      }
      closeModal(); markChanged(); showToast('Concurso excluído.');
      break;
    }
    case 'new-disciplina': openDisciplinaForm(id, null); break;
    case 'edit-disciplina': {
      const d = disciplinaById(id);
      if (d) openDisciplinaForm(d.concursoId, d);
      break;
    }
    case 'toggle-disciplina':
      state.expanded[id] = state.expanded[id] === false ? true : false;
      render();
      break;
    case 'move-disciplina': {
      const d = disciplinaById(id);
      if (d && moveItem(disciplinasDoConcurso(d.concursoId), id, Number(target.dataset.dir))) markChanged();
      break;
    }
    case 'delete-disciplina': {
      const d = disciplinaById(id);
      if (d) confirmDelete('Excluir disciplina?',
        '"' + d.nome + '" e os ' + topicosDaDisciplina(id).length + ' tópico(s) dela serão apagados.',
        'confirm-delete-disciplina', id);
      break;
    }
    case 'confirm-delete-disciplina':
      state.data.topicos = state.data.topicos.filter((t) => t.disciplinaId !== id);
      state.data.disciplinas = state.data.disciplinas.filter((d) => d.id !== id);
      closeModal(); markChanged(); showToast('Disciplina excluída.');
      break;
    case 'new-topico': openTopicoForm(id, null); break;
    case 'new-assunto': openTopicoForm(null, null, id); break;
    case 'edit-topico': {
      const t = topicoById(id);
      if (t) openTopicoForm(t.disciplinaId, t);
      break;
    }
    case 'set-status': {
      const t = topicoById(id);
      if (t && STATUS[target.dataset.status]) { setStatusTopico(t, target.dataset.status); markChanged(); }
      break;
    }
    case 'move-topico': {
      const t = topicoById(id);
      if (t && moveItem(topicosDaDisciplina(t.disciplinaId), id, Number(target.dataset.dir))) markChanged();
      break;
    }
    case 'delete-topico': {
      const t = topicoById(id);
      if (t) confirmDelete('Excluir tópico?', '"' + t.nome + '" será apagado.', 'confirm-delete-topico', id);
      break;
    }
    case 'confirm-delete-topico':
      state.data.topicos = state.data.topicos.filter((t) => t.id !== id);
      closeModal(); markChanged(); showToast('Tópico excluído.');
      break;
    case 'complete-revisao': {
      const t = topicoById(id);
      const dias = Number(target.dataset.dias);
      if (t) {
        const rev = (t.revisoes || []).find((r) => r.dias === dias && !r.concluidaEm);
        if (rev) {
          rev.concluidaEm = todayISO();
          if (!(t.revisoes || []).some((r) => !r.concluidaEm) && t.status === 'revisao') t.status = 'finalizado';
          else if (t.status === 'finalizado') t.status = 'revisao';
          markChanged(); showToast('Revisão concluída. Bom trabalho!');
        }
      }
      break;
    }
    case 'filter-status':
      state.statusFilter = target.dataset.filter || 'todos';
      render();
      break;
    case 'load-example': {
      try {
        const resultado = importarPlano(clone(PLANO_EXEMPLO_IFAP));
        markChanged();
        navigate('concursos');
        showToast('Plano de exemplo carregado: ' + resultado.qtdDisciplinas + ' disciplinas e ' +
          resultado.qtdTopicos + ' tópicos. É um concurso encerrado, só como modelo — exclua quando quiser.');
      } catch (_) { showToast('Não consegui carregar o exemplo.'); }
      break;
    }
    case 'export': exportBackup(); break;
    case 'import': { const f = el('importFile'); if (f) f.click(); break; }
    case 'import-plan': { const f = el('importPlanFile'); if (f) f.click(); break; }
    case 'remove-token':
      if (state.config) {
        state.config.token = '';
        state.config.cloudEnabled = false;
        storageSet(CONFIG_KEY, state.config);
      }
      state.pending = null; savePending();
      setSync('local', 'Só neste telefone'); render();
      showToast('Token removido deste aparelho. Dados só neste telefone.');
      break;
    default: break;
  }
}

function exportBackup() {
  const data = normalizeData(clone(state.data));
  const blob = new Blob([JSON.stringify(data, null, 2) + '\n'], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'rumo-a-aprovacao-backup-' + todayISO() + '.json';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast('Backup exportado (sem token).');
}

function handleImportFile(file) {
  if (!file) return;
  file.text().then((text) => {
    const imported = normalizeData(JSON.parse(text));
    openModal('Importar backup?', 'Os dados atuais serão substituídos pelos do arquivo: ' +
      imported.concursos.length + ' concurso(s), ' + imported.disciplinas.length +
      ' disciplina(s) e ' + imported.topicos.length + ' tópico(s).',
      '<div class="form-actions"><button type="button" class="btn" id="confirmImport">Importar e substituir</button>' +
      '<button type="button" class="btn ghost" data-action="close-modal">Cancelar</button></div>');
    el('confirmImport').addEventListener('click', () => {
      state.data = imported;
      state.concursoId = imported.concursos.length ? sorted(imported.concursos)[0].id : null;
      closeModal(); markChanged(); showToast('Backup importado.');
    });
  }).catch(() => showToast('Não consegui ler esse arquivo. Confira se é um backup JSON do Rumo à Aprovação.'));
}

function handleImportPlanFile(file) {
  if (!file) return;
  file.text().then((text) => {
    const plano = JSON.parse(text);
    const resultado = importarPlano(plano);
    markChanged();
    navigate('concursos');
    showToast('Plano importado: "' + resultado.concurso.nome + '" com ' + resultado.qtdDisciplinas +
      ' disciplina(s) e ' + resultado.qtdTopicos + ' tópico(s).');
  }).catch(() => showToast('Não consegui importar esse plano. Confira se é um JSON de plano (concurso, disciplinas e tópicos).'));
}

function handleSubmit(event) {
  const form = event.target;
  if (!form || !form.id) return;
  event.preventDefault();
  const values = {};
  new FormData(form).forEach((value, key) => { values[key] = String(value).trim(); });
  const agora = new Date().toISOString();

  if (form.id === 'concursoForm') {
    if (!values.nome) { showToast('Escreva o nome do concurso.'); return; }
    const existing = form.dataset.id ? concursoById(form.dataset.id) : null;
    if (existing) {
      Object.assign(existing, {
        nome: values.nome, orgao: values.orgao || '', cargo: values.cargo || '',
        edital: values.edital || '', dataProva: values.dataProva || '',
        observacoes: values.observacoes || '', updatedAt: agora
      });
      showToast('Concurso atualizado.');
    } else {
      const concurso = {
        id: makeId(), nome: values.nome, orgao: values.orgao || '', cargo: values.cargo || '',
        edital: values.edital || '', dataProva: values.dataProva || '',
        observacoes: values.observacoes || '', ordem: state.data.concursos.length,
        createdAt: agora, updatedAt: agora
      };
      state.data.concursos.push(concurso);
      state.concursoId = concurso.id;
      showToast('Concurso criado. Agora adicione as disciplinas do edital.');
    }
    closeModal(); markChanged(); navigate('concursos');
  } else if (form.id === 'disciplinaForm') {
    if (!values.nome) { showToast('Escreva a Disciplina / Projeto.'); return; }
    const existing = form.dataset.id ? disciplinaById(form.dataset.id) : null;
    if (existing) {
      existing.nome = values.nome; existing.bloco = values.bloco || ''; existing.updatedAt = agora;
      showToast('Disciplina atualizada.');
    } else {
      state.data.disciplinas.push({
        id: makeId(), concursoId: form.dataset.concurso, nome: values.nome,
        bloco: values.bloco || '',
        ordem: disciplinasDoConcurso(form.dataset.concurso).length,
        createdAt: agora, updatedAt: agora
      });
      showToast('Disciplina criada. Adicione os módulos/tópicos dela.');
    }
    closeModal(); markChanged();
  } else if (form.id === 'topicoForm') {
    if (!values.disciplina) { showToast('Escreva a Disciplina / Projeto (ou escolha uma existente).'); return; }
    if (!values.nome) { showToast('Escreva o Módulo / Tópico.'); return; }
    const disciplinaAlvo = resolverDisciplina(form.dataset.concurso, values.bloco, values.disciplina);
    if (!disciplinaAlvo) { showToast('Não consegui identificar o concurso desse assunto.'); return; }
    const feitas = toInt(values.questoesFeitas);
    const acertos = toInt(values.questoesAcertos);
    if (acertos > feitas) { showToast('Questões acertadas não pode ser maior que as feitas.'); return; }
    const existing = form.dataset.id ? topicoById(form.dataset.id) : null;
    const teoria = Boolean(form.querySelector('input[name="teoriaLida"]') &&
      form.querySelector('input[name="teoriaLida"]').checked);
    if (existing) {
      const statusAnterior = existing.status;
      Object.assign(existing, {
        disciplinaId: disciplinaAlvo.id,
        nome: values.nome, assunto: values.assunto || '', teoriaLida: teoria,
        questoesFeitas: feitas, questoesAcertos: acertos,
        dataInicio: values.dataInicio || '', dataFim: values.dataFim || '',
        anotacoes: values.anotacoes || '', updatedAt: agora
      });
      if (values.status && values.status !== statusAnterior) setStatusTopico(existing, values.status);
      showToast('Tópico e métricas salvos.');
    } else {
      const topico = {
        id: makeId(), disciplinaId: disciplinaAlvo.id, nome: values.nome,
        assunto: values.assunto || '', status: 'pendente', teoriaLida: teoria,
        questoesFeitas: feitas, questoesAcertos: acertos,
        dataInicio: values.dataInicio || '', dataFim: values.dataFim || '',
        anotacoes: values.anotacoes || '', revisoes: [],
        ordem: topicosDaDisciplina(disciplinaAlvo.id).length,
        createdAt: agora, updatedAt: agora
      };
      state.data.topicos.push(topico);
      if (values.status && values.status !== 'pendente') setStatusTopico(topico, values.status);
      showToast('Assunto criado em ' + (disciplinaAlvo.bloco ? disciplinaAlvo.bloco + ' › ' : '') + disciplinaAlvo.nome + ', com as métricas de planejamento.');
    }
    closeModal(); markChanged();
  } else if (form.id === 'settingsForm') {
    const previous = state.config || {};
    const enableCloud = Boolean(form.querySelector('input[name="cloudEnabled"]') &&
      form.querySelector('input[name="cloudEnabled"]').checked);
    state.config = {
      owner: values.owner || previous.owner || '',
      repo: values.repo || previous.repo || 'rumo-a-aprovacao-dados',
      branch: values.branch || 'main',
      path: values.path || 'dados.json',
      recorderName: values.recorderName || '',
      token: values.token || previous.token || '',
      cloudEnabled: enableCloud
    };
    storageSet(CONFIG_KEY, state.config);
    if (!enableCloud) {
      state.pending = null; savePending(); saveCache();
      setSync('local', 'Só neste telefone');
      render();
      showToast('Dados salvos só neste telefone.');
    } else if (!state.config.owner || !state.config.repo || !state.config.token) {
      showToast('Para ativar a nuvem, preencha usuário, repositório e token.');
      render();
    } else {
      const localEmpty = !state.data.concursos.length && !state.data.disciplinas.length && !state.data.topicos.length;
      if (localEmpty && !state.sha) {
        loadRemote({ force: true }).then(() => render());
      } else {
        state.pending = { data: clone(state.data), baseSha: state.sha, savedAt: new Date().toISOString() };
        savePending();
        saveRemote(false).then(() => render());
      }
      showToast('Nuvem ativada. Sincronizando com o GitHub…');
    }
  }
}

function init() {
  loadLocalState();
  render();
  document.querySelectorAll('.bottom-nav button').forEach((button) => {
    button.addEventListener('click', () => navigate(button.dataset.view));
  });
  el('syncButton').addEventListener('click', () => {
    if (cloudEnabled()) {
      if (state.pending) saveRemote(false); else loadRemote({ force: true });
    } else {
      navigate('more');
    }
  });
  let pointerDownOnBackdrop = false;
  document.addEventListener('pointerdown', (event) => {
    pointerDownOnBackdrop = !!(event.target.classList &&
      event.target.classList.contains('modal-backdrop'));
  });
  document.addEventListener('click', (event) => {
    const target = event.target.closest('[data-action]');
    if (!target) return;
    if (target.dataset.action === 'backdrop' &&
        (event.target !== target || !pointerDownOnBackdrop)) return;
    handleAction(target.dataset.action, target);
  });
  document.addEventListener('submit', handleSubmit);
  document.addEventListener('input', (event) => {
    if (event.target && event.target.id === 'topicoSearch') {
      state.search = event.target.value;
      const pos = event.target.selectionStart;
      render();
      const input = el('topicoSearch');
      if (input) { input.focus(); try { input.setSelectionRange(pos, pos); } catch (_) { /* ok */ } }
    }
  });
  document.addEventListener('change', (event) => {
    if (event.target && event.target.id === 'importFile') {
      handleImportFile(event.target.files && event.target.files[0]);
      event.target.value = '';
    }
    if (event.target && event.target.id === 'importPlanFile') {
      handleImportPlanFile(event.target.files && event.target.files[0]);
      event.target.value = '';
    }
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeModal();
  });
  window.addEventListener('online', () => {
    if (cloudEnabled() && state.pending) saveRemote(false);
    checkNotifications();
  });
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => { /* offline opcional */ });
  }
  if (window.AppPrefs) {
    window.AppPrefs.init({
      getAlerts: () => rumoAlerts(),
      onChange: () => render(),
      toast: showToast
    });
  }
  if (cloudEnabled()) {
    if (state.pending) saveRemote(false);
    else loadRemote({ silent: true });
  }
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    normalizeData, emptyData, encodeBase64Utf8, decodeBase64Utf8, escapeHtml,
    isConflictStatus, metricas, agendarRevisoes, setStatusTopico, importarPlano,
    revisoesPendentes, rumoAlerts, addDaysISO, PLANO_EXEMPLO_IFAP, state,
    resolverDisciplina, disciplinasPorBloco, blocosDoConcurso, renderPlano, renderRelatorios, renderHome
  };
}
