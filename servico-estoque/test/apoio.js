const { generateKeyPairSync, randomUUID } = require('node:crypto');
const { emitirToken, chavePrivada } = require('../config/seguranca');

function par() {
  const k = generateKeyPairSync('ed25519');
  return { privada: k.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'), publica: k.publicKey.export({ format: 'der', type: 'spki' }).toString('base64') };
}
// Duplo mínimo do cliente Supabase. As regras SQL são testadas no PostgreSQL por npm run test:sql.
function bancoFalso() {
  const t = { produtos: [], eventos_estoque_outbox: [], migracoes_estoque: [{ versao: 2 }] };
  const estado = { fora: false };
  const novo = (nome, estoque) => {
    const p = { id: t.produtos.length + 1, public_id: randomUUID(), nome, preco: 12.5, estoque, estoque_minimo: 5, disponivel: true, custo_secreto: 'nao-expor' };
    t.produtos.push(p); return p;
  };
  return {
    t, estado, novo,
    from(nome) {
      let linhas = t[nome]; let faixa = null; let apagar = false;
      const q = {
        select() { return q; }, order() { return q; },
        eq(c, v) { linhas = linhas.filter(l => l[c] === v); return q; },
        range(a, b) { faixa = [a, b + 1]; return q; },
        insert([dados]) { const l = { ...novo(dados.nome, dados.estoque), ...dados }; t.produtos[t.produtos.length - 1] = l; linhas = [l]; return q; },
        delete() { apagar = true; return q; },
        async maybeSingle() { return estado.fora ? { data: null, error: { message: 'amqps://u:senha@host tabela produtos' } } : { data: linhas[0] || null, error: null }; },
        then(ok, ruim) {
          if (estado.fora) return Promise.resolve({ data: null, error: { message: 'SELECT secreto FROM produtos' } }).then(ok, ruim);
          if (apagar) t[nome] = t[nome].filter(l => !linhas.includes(l));
          return Promise.resolve({ data: faixa ? linhas.slice(...faixa) : linhas, error: null }).then(ok, ruim);
        }
      };
      return q;
    },
    async rpc(nome, p) {
      const produto = t.produtos.find(x => x.id === p.p_produto_id);
      if (!produto) return { error: { code: 'P0002' } };
      if (t.eventos_estoque_outbox.some(e => e.evento_id === p.p_evento_id)) return { error: { code: '23505' } };
      const saldo = produto.estoque + (p.p_tipo === 'SAIDA' ? -1 : 1) * p.p_quantidade;
      if (saldo < 0) return { error: { code: 'P0001' } };
      const evento = { eventoId: p.p_evento_id, produtoId: produto.id, nomeProduto: produto.nome, tipo: p.p_tipo,
        quantidadeMovimentada: p.p_quantidade, saldoAnterior: produto.estoque, saldoAtual: saldo, estoqueMinimo: 5, timestamp: new Date().toISOString() };
      produto.estoque = saldo;
      t.eventos_estoque_outbox.push({ evento_id: p.p_evento_id, payload: evento });
      return { data: evento, error: null };
    }
  };
}
async function ouvir(app) {
  const s = app.listen(0, '127.0.0.1');
  await new Promise(r => s.once('listening', r));
  let fechado = false;
  return { base: `http://127.0.0.1:${s.address().port}`, async fechar() {
    if (fechado) return; fechado = true;
    s.closeAllConnections(); await new Promise(r => s.close(r)); app.locals?.banco?.close();
  } };
}
const credencial = (chave, dados) => `Bearer ${emitirToken(chavePrivada(chave), { iss: 'gateway', sub: randomUUID(), papel: 'admin', ...dados })}`;
async function req(url, { metodo, corpo, auth, chave, bruto, tipo } = {}) {
  const r = await fetch(url, {
    method: metodo || (corpo || bruto ? 'POST' : 'GET'), body: bruto ?? (corpo && JSON.stringify(corpo)),
    headers: { ...((corpo || bruto) && { 'Content-Type': tipo || 'application/json' }), ...(auth && { Authorization: auth }), ...(chave && { 'Idempotency-Key': chave }) }
  });
  const texto = await r.text();
  return { status: r.status, headers: r.headers, texto, corpo: texto ? JSON.parse(texto) : null };
}
function conferirProblema(assert, r, status) {
  assert.equal(r.status, status, r.texto);
  assert.match(r.headers.get('content-type'), /^application\/problem\+json/);
  for (const c of ['type', 'title', 'status', 'detail', 'instance', 'traceId', 'timestamp']) assert.ok(r.corpo[c], `falta ${c}`);
  assert.equal(r.corpo.status, status);
  assert.equal(r.corpo.traceId, r.headers.get('x-request-id'));
}

module.exports = { par, bancoFalso, ouvir, credencial, req, conferirProblema };
