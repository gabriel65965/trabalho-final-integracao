const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, generateKeyPairSync } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { mkdtempSync, rmSync } = require('node:fs');
const path = require('node:path');
const { criarMonitor } = require('../services/banco');
const { tratar } = require('../services/consumidor');
const { criarApp } = require('../app');
const { emitirToken } = require('../config/seguranca');

const PED = 'pedidos.eventos'; const EST = 'estoque.eventos';
const id = randomUUID(); const dono = randomUUID(); const admin = { id: randomUUID(), papel: 'admin' };
const pag = { limit: 50, offset: 0 };
const status = { criado: 'PENDENTE', pendente: 'PENDENTE', confirmado: 'CONFIRMADO', recusado: 'RECUSADO' };
const pedido = (nome, sequencia, extra) => ({
  eventoId: randomUUID(), tipo: 'pedido.' + nome, pedidoId: id, donoId: dono, produtoId: 1, quantidade: 2, sequencia,
  status: status[nome], motivo: nome === 'recusado' ? 'Estoque insuficiente' : null, timestamp: new Date().toISOString(), ...extra
});
const baixa = extra => ({ eventoId: id, produtoId: 1, tipo: 'SAIDA', quantidadeMovimentada: 2, saldoAtual: 3, ...extra });

const casos = [
  ['confirmado com baixa', [[PED, pedido('confirmado', 2)], [EST, baixa()]], 0, 'OK'],
  ['baixa antes do pedido', [[EST, baixa()], [PED, pedido('confirmado', 2)]], 0, 'OK'],
  ['confirmado aguardando baixa', [[PED, pedido('confirmado', 2)]], 1000, 'AGUARDANDO'],
  ['confirmado sem baixa no prazo', [[PED, pedido('confirmado', 2)]], 31000, 'DIVERGENTE'],
  ['recusado', [[PED, pedido('recusado', 2)]], 0, 'RECUSADO'],
  ['recusado com baixa', [[PED, pedido('recusado', 2)], [EST, baixa()]], 0, 'DIVERGENTE'],
  ['pendente', [[PED, pedido('criado', 1)], [PED, pedido('pendente', 2)]], 99999, 'PENDENTE'],
  ['baixado sem confirmação', [[PED, pedido('pendente', 2)], [EST, baixa()]], 31000, 'DIVERGENTE'],
  ['baixa com quantidade errada', [[PED, pedido('confirmado', 2)], [EST, baixa({ quantidadeMovimentada: 1 })]], 0, 'DIVERGENTE'],
  ['evento antigo não reverte o estado', [[PED, pedido('confirmado', 2)], [EST, baixa()], [PED, pedido('criado', 1)]], 0, 'OK'],
  ['reentrega duplicada', [[PED, pedido('confirmado', 2)], [EST, baixa()], [EST, baixa()]], 0, 'OK']
];
for (const [nome, eventos, agora, esperado] of casos) {
  test(`regressão: ${nome}: ${esperado}`, t => {
    const m = criarMonitor(':memory:', 30000); t.after(() => m.fechar());
    for (const [origem, e] of eventos) m.registrar(origem, e, 0);
    assert.equal(m.listar(admin, pag, agora)[0].situacao, esperado);
  });
}

test('regressão: movimentação manual não aparece como pedido', t => {
  const m = criarMonitor(':memory:'); t.after(() => m.fechar());
  m.registrar(EST, baixa()); assert.deepEqual(m.listar(admin, pag), []);
});

test('regressão: mensagem inválida vai para a fila de erros e a válida recebe ack', async t => {
  const m = criarMonitor(':memory:'); t.after(() => m.fechar());
  const chamadas = [];
  const canal = { ack: () => chamadas.push('ack'), nack: (msg, todos, reenfileirar) => chamadas.push(`nack:${reenfileirar}`) };
  for (const x of ['{', '{}', JSON.stringify(pedido('confirmado', 1, { donoId: 'x' })), JSON.stringify(pedido('confirmado', 1, { donoId: undefined })), JSON.stringify(pedido('confirmado', 2))]) {
    await tratar(canal, { content: Buffer.from(x), fields: { exchange: PED } }, m);
  }
  assert.deepEqual(chamadas, ['nack:false', 'nack:false', 'nack:false', 'ack', 'ack']);
});

test('evento posterior não troca o dono do pedido', t => {
  const m = criarMonitor(':memory:'); t.after(() => m.fechar()); const outro = randomUUID();
  m.registrar(PED, pedido('criado', 1)); m.registrar(PED, pedido('confirmado', 2, { donoId: outro }));
  assert.equal(m.buscar(id, { id: outro, papel: 'cliente' }), undefined);
  assert.ok(m.buscar(id, { id: dono, papel: 'cliente' }));
});

test('banco anterior ao login migra sem perder dados e só admin vê o legado', t => {
  const pasta = mkdtempSync(path.join(require('node:os').tmpdir(), 'mon-')); const arquivo = path.join(pasta, 'm.sqlite');
  const b = new DatabaseSync(arquivo);
  b.exec(`CREATE TABLE pedidos (id TEXT PRIMARY KEY, sequencia INTEGER NOT NULL, produto_id INTEGER NOT NULL, quantidade INTEGER NOT NULL, status TEXT NOT NULL, motivo TEXT, atualizado_em TEXT NOT NULL, recebido_ms INTEGER NOT NULL);
    CREATE TABLE baixas (evento_id TEXT PRIMARY KEY, produto_id INTEGER NOT NULL, tipo TEXT NOT NULL, quantidade INTEGER NOT NULL, saldo_atual INTEGER NOT NULL, recebido_ms INTEGER NOT NULL);
    INSERT INTO pedidos VALUES ('${id}', 1, 1, 2, 'PENDENTE', NULL, '2026-01-01', 0)`); b.close();
  assert.throws(() => criarMonitor(arquivo, 1, { migrar: false }), /Migration pendente/);
  const m = criarMonitor(arquivo); t.after(() => { m.fechar(); rmSync(pasta, { recursive: true }); });
  assert.ok(m.buscar(id, admin)); assert.equal(m.buscar(id, { id: dono, papel: 'cliente' }), undefined);
});

test('HTTP: anônimo 401, dono 200, vizinho 404 idêntico ao inexistente, admin vê todos', async t => {
  const m = criarMonitor(':memory:'); const k = generateKeyPairSync('ed25519');
  const s = criarApp(m, { conectado: true }, k.publicKey.export({ format: 'der', type: 'spki' }).toString('base64')).listen(0, '127.0.0.1');
  await new Promise(r => s.once('listening', r)); t.after(() => { s.closeAllConnections(); s.close(); m.fechar(); });
  m.registrar(PED, pedido('confirmado', 2)); m.registrar(EST, baixa());
  const pedir = async (caminho, sub, papel = 'cliente', aud = 'monitor') => {
    const r = await fetch(`http://127.0.0.1:${s.address().port}${caminho}`, sub ? { headers: { Authorization: `Bearer ${emitirToken(k.privateKey, { iss: 'gateway', aud, sub, papel })}` } } : {});
    return { status: r.status, tipo: r.headers.get('content-type'), corpo: await r.json() };
  };
  const vizinho = randomUUID(); const url = `/pedidos/${id}`;
  for (const c of ['/resumo', '/pedidos', url, '/nada']) assert.equal((await pedir(c)).status, 401);
  assert.equal((await pedir(url, dono, 'cliente', 'estoque')).status, 401);
  assert.equal((await pedir(url, dono)).corpo.situacao, 'OK');
  const [alheio, nada] = [await pedir(url, vizinho), await pedir(`/pedidos/${randomUUID()}`, vizinho)];
  const limpar = ({ corpo: { instance, traceId, timestamp, ...resto }, ...r }) => ({ ...r, resto });
  assert.equal(alheio.status, 404); assert.deepEqual(limpar(alheio), limpar(nada));
  assert.match(alheio.tipo, /problem\+json/);
  assert.deepEqual((await pedir('/pedidos', vizinho)).corpo, []);
  assert.equal((await pedir('/pedidos', dono)).corpo.length, 1);
  assert.equal((await pedir('/resumo', vizinho)).corpo.resumo.OK, 0);
  assert.equal((await pedir('/resumo', dono)).corpo.resumo.OK, 1);
  assert.equal((await pedir(url, admin.id, 'admin')).status, 200);
  assert.equal((await pedir('/pedidos', admin.id, 'admin')).corpo.length, 1);
  assert.equal((await pedir('/resumo', admin.id, 'admin')).corpo.resumo.OK, 1);
  assert.equal((await pedir('/pedidos?limit=101', dono)).status, 400);
});
