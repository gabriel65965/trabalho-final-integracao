// Cliente HTTP único. A sessão vive em cookie HttpOnly: nenhum código daqui vê o token.
class ErroApi extends Error {
  constructor(status, problema, espera) {
    super(problema.detail || 'Não foi possível concluir a operação.');
    Object.assign(this, { status, problema, espera });
  }
}

async function api(caminho, { corpo, chave, sinal } = {}) {
  let r; let dados = null;
  const prazo = AbortSignal.timeout(40000);
  try {
    r = await fetch('/api/' + caminho, {
      method: corpo ? 'POST' : 'GET', body: corpo && JSON.stringify(corpo), credentials: 'same-origin',
      signal: sinal ? AbortSignal.any([sinal, prazo]) : prazo,
      headers: { ...(corpo && { 'Content-Type': 'application/json' }), ...(chave && { 'Idempotency-Key': chave }) }
    });
    if (r.status !== 204) dados = await r.json();
  } catch {
    throw new ErroApi(0, { detail: 'Sem conexão com o sistema. Verifique se ele está ligado e tente de novo.' });
  }
  if (r.ok) return { status: r.status, dados };
  // 401 na área logada encerra a tela; na tela de login é só credencial inválida.
  if (r.status === 401 && location.pathname !== '/login') location.replace('/login');
  throw new ErroApi(r.status, dados, Number(r.headers.get('Retry-After')) || 0);
}

const $ = id => document.getElementById(id);
function criar(tag, texto, classe) {
  const el = document.createElement(tag);
  if (texto !== undefined) el.textContent = texto;
  if (classe) el.className = classe;
  return el;
}
function retorno(id, texto, tipo = '') { $(id).textContent = texto; $(id).className = 'retorno ' + tipo; }
function mensagem(erro) {
  if (erro.status === 429) return `${erro.message} Tente em ${erro.espera} s.`;
  const campos = (erro.problema?.invalidParams || []).map(p => `${p.name}: ${p.reason}`).join('. ');
  return (erro.status ? `HTTP ${erro.status}: ` : '') + erro.message + (campos ? ` ${campos}.` : '');
}
