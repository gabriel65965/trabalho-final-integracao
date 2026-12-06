const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { randomUUID, generateKeyPairSync } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { criarAppPedidos } = require('../app');
const { abrirBanco, migracoes } = require('../config/database');
const { emitirToken, verificarToken, chavePublica } = require('../config/seguranca');
const { transacao, pendentes } = require('../services/outbox');
const { criarRepositorio } = require('../services/repositorio');
const { publicarPendentes } = require('../services/publicador');

const gw = generateKeyPairSync('ed25519'); const ped = generateKeyPairSync('ed25519');
const b64 = (k, type) => k.export({ format: 'der', type }).toString('base64');
const ana = { id: randomUUID(), papel: 'cliente' }; const bia = { id: randomUUID(), papel: 'cliente' }; const admin = { id: randomUUID(), papel: 'admin' };

async function ouvir(app) {
  const s = app.listen(0, '127.0.0.1');
  await new Promise(r => s.once('listening', r));
  let fechado = false;
  return { base: `http://127.0.0.1:${s.address().port}`, async fechar() {
    if (fechado) return; fechado = true;
    s.closeAllConnections(); await new Promise(r => s.close(r)); app.locals.banco?.close();
  } };
}
async function ambiente(t, { arquivoBanco = ':memory:' } = {}) {
  const appEstoque = express(); appEstoque.use(express.json());
  const estado = { saldo: 5, eventos: new Map(), perderResposta: false, indisponivel: false, baixas: 0 };
  appEstoque.use((req, res, next) => {
    // O Estoque só aceita a identidade do serviço de Pedidos.
    const q = verificarToken((req.headers.authorization || '').slice(7), 'estoque', { pedidos: { chave: chavePublica(b64(ped.publicKey, 'spki')), papeis: ['servico'] } });
    if (!q) return res.status(401).json({});
    if (estado.indisponivel) return res.status(503).json({});
    next();
  });
  appEstoque.get('/produtos/:id', (req, res) => {
    if (req.params.id !== '1') return res.status(404).json(estado.rotaErrada ? {} : { codigo: 'PRODUTO_NAO_ENCONTRADO' });
    res.json({ id: 1, nome: 'Teclado', preco_centavos: 1250, estoque: estado.saldo });
  });
  appEstoque.post('/produtos/:id/movimentar', (req, res) => {
    const chave = req.headers['idempotency-key'];
    if (!chave || req.body.tipo !== 'SAIDA') return res.sendStatus(400);
    let evento = estado.eventos.get(chave);
    if (!evento) {
      if (req.body.quantidade > estado.saldo) return res.status(409).json({});
      estado.saldo -= req.body.quantidade;
      evento = { eventoId: chave, produtoId: 1, tipo: 'SAIDA', quantidadeMovimentada: req.body.quantidade, saldoAtual: estado.saldo };
      estado.eventos.set(chave, evento);
    }
    if (estado.perderResposta) { estado.perderResposta = false; return res.socket.destroy(); }
    res.json(estado.corromper ? estado.corromper(evento) : { evento });
  });
  const estoque = await ouvir(appEstoque); t.after(() => estoque.fechar());
  const iniciar = () => ouvir(criarAppPedidos({ estoqueUrl: estoque.base, arquivoBanco, timeoutMs: 400, chaveGateway: b64(gw.publicKey, 'spki'), chavePropria: b64(ped.privateKey, 'pkcs8') }));
  const pedidos = await iniciar(); t.after(() => pedidos.fechar());
  const pedir = async (caminho, { quem = ana, corpo, chave, base = pedidos.base, aud = 'pedidos' } = {}) => {
    const r = await fetch(base + caminho, { method: corpo ? 'POST' : 'GET', body: corpo && JSON.stringify(corpo), headers: {
      ...(quem && { Authorization: `Bearer ${emitirToken(gw.privateKey, { iss: 'gateway', aud, sub: quem.id, papel: quem.papel })}` }),
      ...(corpo && { 'Content-Type': 'application/json' }), ...(chave && { 'Idempotency-Key': chave })
    } });
    return { status: r.status, tipo: r.headers.get('content-type'), corpo: await r.json() };
  };
  const post = (corpo, chave = randomUUID(), opcoes) => pedir('/pedidos', { corpo, chave, ...opcoes });
  return { estado, pedidos, pedir, post, iniciar };
}
async function comBanco(t) {
  const pasta = mkdtempSync(path.join(tmpdir(), 'pedidos-')); const arquivoBanco = path.join(pasta, 'p.sqlite');
  const a = await ambiente(t, { arquivoBanco }); const banco = abrirBanco(arquivoBanco);
  t.after(async () => { await a.pedidos.fechar(); banco.close(); rmSync(pasta, { recursive: true, force: true, maxRetries: 5 }); });
  return { ...a, banco, tipos: () => pendentes(banco).map(p => p.evento.tipo) };
}
const limpar = ({ corpo: { instance, traceId, timestamp, ...resto }, ...r }) => ({ ...r, resto });

test('anônimo e credencial de outro serviço: 401 em todas as rotas, nada gravado', async t => {
  const a = await comBanco(t);
  for (const opcoes of [{ quem: null }, { aud: 'estoque' }, { quem: { id: 'x', papel: 'cliente' } }, { quem: { id: ana.id, papel: 'servico' } }]) {
    for (const c of ['/pedidos', `/pedidos/${randomUUID()}`, '/nada']) {
      const r = await a.pedir(c, opcoes); assert.equal(r.status, 401); assert.match(r.tipo, /problem\+json/);
    }
    assert.equal((await a.post({ produto_id: 1, quantidade: 1 }, randomUUID(), opcoes)).status, 401);
  }
  assert.equal(a.banco.prepare('SELECT count(*) AS n FROM pedidos').get().n, 0); assert.equal(a.estado.saldo, 5);
});

test('BOLA leitura: pedido alheio responde igual a inexistente, e o dono e o admin leem', async t => {
  const a = await ambiente(t); const { corpo } = await a.post({ produto_id: 1, quantidade: 1 });
  const alheio = await a.pedir(`/pedidos/${corpo.id}`, { quem: bia });
  assert.equal(alheio.status, 404);
  assert.deepEqual(limpar(alheio), limpar(await a.pedir(`/pedidos/${randomUUID()}`, { quem: bia })));
  assert.deepEqual(limpar(alheio), limpar(await a.pedir('/pedidos/1', { quem: bia })));
  assert.equal((await a.pedir(`/pedidos/${corpo.id}`)).corpo.id, corpo.id);
  assert.equal((await a.pedir(`/pedidos/${corpo.id}`, { quem: admin })).corpo.id, corpo.id);
});

test('BOLA listagem: cada cliente vê só os seus; admin vê todos; paginação não fura o escopo', async t => {
  const a = await ambiente(t);
  await a.post({ produto_id: 1, quantidade: 1 }); await a.post({ produto_id: 1, quantidade: 1 }, randomUUID(), { quem: bia });
  for (const quem of [ana, bia]) for (const q of ['', '?limit=100', '?limit=1']) assert.equal((await a.pedir('/pedidos' + q, { quem })).corpo.length, 1);
  assert.deepEqual((await a.pedir('/pedidos?limit=1&page=2', { quem: bia })).corpo, []);
  assert.equal((await a.pedir('/pedidos', { quem: admin })).corpo.length, 2);
  for (const q of ['limit=101', 'limit=0', 'page=0', 'limit=x']) assert.equal((await a.pedir('/pedidos?' + q)).status, 400);
});

test('BOLA escrita: usar a chave de outra pessoa não lê, não retoma nem altera o pedido dela', async t => {
  const a = await comBanco(t); const chave = randomUUID(); a.estado.indisponivel = true;
  const daAna = (await a.post({ produto_id: 1, quantidade: 2 }, chave)).corpo.pedido; a.estado.indisponivel = false;
  const antes = a.banco.prepare('SELECT * FROM pedidos WHERE id = ?').get(daAna.id);
  const daBia = await a.post({ produto_id: 1, quantidade: 2 }, chave, { quem: bia });
  assert.equal(daBia.status, 201); assert.notEqual(daBia.corpo.id, daAna.id);
  const porId = await a.post({ produto_id: 1, quantidade: 1 }, daAna.id, { quem: bia });
  assert.equal(porId.status, 201); assert.notEqual(porId.corpo.id, daAna.id);
  assert.deepEqual(a.banco.prepare('SELECT * FROM pedidos WHERE id = ?').get(daAna.id), antes);
  assert.equal((await a.post({ produto_id: 1, quantidade: 2 }, chave)).corpo.id, daAna.id);
});

test('BOLA: admin não retoma nem altera pedido de cliente pela chave', async t => {
  const a = await comBanco(t); const chave = randomUUID(); const { corpo } = await a.post({ produto_id: 1, quantidade: 1 }, chave);
  const r = await a.post({ produto_id: 1, quantidade: 1 }, chave, { quem: admin });
  assert.equal(r.status, 201); assert.notEqual(r.corpo.id, corpo.id);
});

test('repositório: escrita com outro dono afeta zero linhas, não gera evento e falha', t => {
  const banco = abrirBanco(':memory:'); t.after(() => banco.close()); const r = criarRepositorio(banco);
  const p = r.criar(ana.id, randomUUID(), 1, 1); const eventos = pendentes(banco).length;
  assert.throws(() => r.confirmar(p.id, bia.id)); assert.throws(() => r.falhar(p.id, bia.id, 'RECUSADO', { message: 'x', status: 409 }));
  r.fotografar(p.id, bia.id, { nome: 'X', preco_centavos: 1 });
  assert.deepEqual(r.ver(p.id, ana), p); assert.equal(pendentes(banco).length, eventos);
  r.confirmar(p.id, ana.id); assert.throws(() => r.falhar(p.id, ana.id, 'RECUSADO', { message: 'x', status: 409 }));
  assert.equal(r.ver(p.id, ana).status, 'CONFIRMADO');
});

test('campos extras no corpo (dono, preço, status) são recusados', async t => {
  const a = await comBanco(t);
  for (const extra of [{ dono_id: bia.id }, { preco_centavos: 1 }, { status: 'CONFIRMADO' }, { id: randomUUID() }]) {
    const r = await a.post({ produto_id: 1, quantidade: 1, ...extra });
    assert.equal(r.status, 400); assert.equal(r.corpo.invalidParams[0].name, Object.keys(extra)[0]);
  }
  assert.equal(a.banco.prepare('SELECT count(*) AS n FROM pedidos').get().n, 0);
});

test('DTO não expõe dono, chave nem http_status; o total é em centavos, do servidor', async t => {
  const a = await ambiente(t); const { corpo } = await a.post({ produto_id: 1, quantidade: 2 });
  assert.deepEqual(Object.keys(corpo).sort(), ['confirmado_em', 'criado_em', 'erro', 'id', 'nome_produto', 'preco_unitario_centavos', 'produto_id', 'quantidade', 'status', 'total_centavos']);
  assert.equal(corpo.total_centavos, 2500);
});

test('evento publicado leva o dono, para o Monitor aplicar a posse', async t => {
  const a = await comBanco(t); await a.post({ produto_id: 1, quantidade: 1 });
  for (const { evento } of pendentes(a.banco)) assert.equal(evento.donoId, ana.id);
});

test('banco anterior ao login migra sem perder pedidos; legado só para admin; produção não migra no boot', t => {
  const pasta = mkdtempSync(path.join(tmpdir(), 'migra-')); const arquivo = path.join(pasta, 'p.sqlite'); const id = randomUUID();
  const velho = new DatabaseSync(arquivo); velho.exec(migracoes[0]);
  velho.prepare("INSERT INTO pedidos (id, produto_id, quantidade, status, criado_em) VALUES (?, 1, 2, 'CONFIRMADO', 'x')").run(id); velho.close();
  assert.throws(() => abrirBanco(arquivo, { migrar: false }), /Migration pendente/);
  const banco = abrirBanco(arquivo, { migrar: true }); t.after(() => { banco.close(); rmSync(pasta, { recursive: true }); });
  const r = criarRepositorio(banco);
  assert.equal(r.ver(id, admin).quantidade, 2); assert.equal(r.ver(id, ana), undefined); assert.equal(r.porChave(id, ana.id), undefined);
  abrirBanco(arquivo, { migrar: false }).close();
});

test('configuração ausente impede a criação do serviço', () => {
  assert.throws(() => criarAppPedidos({ estoqueUrl: 'http://x', arquivoBanco: ':memory:', chavePropria: b64(ped.privateKey, 'pkcs8') }));
  assert.throws(() => criarAppPedidos({ estoqueUrl: 'http://x', arquivoBanco: ':memory:', chaveGateway: b64(gw.publicKey, 'spki') }));
});

test('regressão: confirma com total correto e uma única baixa', async t => {
  const a = await ambiente(t); const chave = randomUUID();
  const r = await a.post({ produto_id: 1, quantidade: 2 }, chave);
  assert.equal(r.status, 201); assert.equal(r.corpo.status, 'CONFIRMADO'); assert.equal(a.estado.saldo, 3);
  const repetido = await a.post({ produto_id: 1, quantidade: 2 }, chave);
  assert.equal(repetido.status, 200); assert.equal(repetido.corpo.id, r.corpo.id); assert.equal(a.estado.saldo, 3);
  assert.equal((await a.post({ produto_id: 1, quantidade: 1 }, chave)).status, 409); assert.equal(a.estado.saldo, 3);
  assert.equal((await a.pedir('/pedidos')).corpo.length, 1);
  assert.equal((await a.pedir(`/pedidos/${r.corpo.id}`)).corpo.status, 'CONFIRMADO');
});

test('regressão: saldo insuficiente e produto inexistente não confirmam pedidos', async t => {
  const a = await ambiente(t);
  for (const [produto_id, quantidade, status] of [[1, 6, 409], [99, 1, 404]]) {
    const r = await a.post({ produto_id, quantidade }); assert.equal(r.status, status); assert.equal(r.corpo.pedido.status, 'RECUSADO');
  }
  assert.equal(a.estado.saldo, 5);
});

test('regressão: dados inválidos são recusados e não geram pedidos', async t => {
  const a = await ambiente(t);
  for (const corpo of [{}, { produto_id: '1', quantidade: 1 }, { produto_id: 1, quantidade: 0 }, { produto_id: 1, quantidade: 1.5 }, { produto_id: 1, quantidade: 1e9 }, []]) assert.equal((await a.post(corpo)).status, 400);
  assert.equal((await a.post({ produto_id: 1, quantidade: 1 }, 'invalida')).status, 400);
  assert.equal((await a.pedir('/pedidos', { corpo: { produto_id: 1, quantidade: 1 } })).status, 400);
  assert.deepEqual((await a.pedir('/pedidos')).corpo, []); assert.equal(a.estado.saldo, 5);
});

test('regressão: resposta perdida permite repetir o pedido mesmo com saldo já zerado', async t => {
  const a = await ambiente(t); const chave = randomUUID(); a.estado.perderResposta = true;
  const r = await a.post({ produto_id: 1, quantidade: 5 }, chave);
  assert.equal(r.status, 503); assert.equal(r.corpo.pedido.status, 'PENDENTE'); assert.equal(a.estado.saldo, 0);
  const repetido = await a.post({ produto_id: 1, quantidade: 5 }, chave);
  assert.equal(repetido.status, 200); assert.equal(repetido.corpo.status, 'CONFIRMADO'); assert.equal(a.estado.saldo, 0);
});

test('regressão: API indisponível mantém pedido pendente e recupera sem novo pedido', async t => {
  const a = await ambiente(t); const chave = randomUUID(); a.estado.indisponivel = true;
  const r = await a.post({ produto_id: 1, quantidade: 1 }, chave);
  assert.equal(r.status, 503); assert.equal(r.corpo.pedido.status, 'PENDENTE'); a.estado.indisponivel = false;
  assert.equal((await a.post({ produto_id: 1, quantidade: 1 }, chave)).corpo.status, 'CONFIRMADO'); assert.equal(a.estado.saldo, 4);
});

test('regressão: resposta perdida seguida de reinício retoma sem segunda baixa', async t => {
  const a = await comBanco(t); const chave = randomUUID(); a.estado.perderResposta = true;
  assert.equal((await a.post({ produto_id: 1, quantidade: 5 }, chave)).status, 503);
  const arquivo = a.banco.location(); await a.pedidos.fechar();
  const segundo = await a.iniciar(); t.after(() => segundo.fechar()); assert.ok(arquivo);
  const r = await a.post({ produto_id: 1, quantidade: 5 }, chave, { base: segundo.base });
  assert.equal(r.status, 200); assert.equal(r.corpo.status, 'CONFIRMADO'); assert.equal(a.estado.saldo, 0);
  assert.equal((await a.pedir(`/pedidos/${r.corpo.id}`, { base: segundo.base })).corpo.total_centavos, 6250);
  await segundo.fechar();
});

test('regressão: HTTP 200 com confirmação inválida deixa pedido pendente e permite recuperar', async t => {
  for (const corromper of [() => ({}), e => ({ evento: { ...e, eventoId: randomUUID() } }), e => ({ evento: { ...e, produtoId: 99 } }), e => ({ evento: { ...e, saldoAtual: -1 } })]) {
    const a = await ambiente(t); const chave = randomUUID(); a.estado.corromper = corromper;
    const r = await a.post({ produto_id: 1, quantidade: 2 }, chave);
    assert.equal(r.status, 503); assert.equal(r.corpo.pedido.status, 'PENDENTE'); a.estado.corromper = null;
    assert.equal((await a.post({ produto_id: 1, quantidade: 2 }, chave)).corpo.status, 'CONFIRMADO'); assert.equal(a.estado.saldo, 3);
  }
});

test('regressão: duas chamadas simultâneas do mesmo pedido produzem somente uma baixa', async t => {
  const a = await ambiente(t); const chave = randomUUID();
  const r = await Promise.all([1, 2].map(() => a.post({ produto_id: 1, quantidade: 2 }, chave)));
  assert.deepEqual(r.map(x => x.status).sort(), [201, 409]); assert.equal(a.estado.saldo, 3);
  assert.equal((await a.pedir('/pedidos')).corpo.length, 1);
});

test('regressão: compras simultâneas de clientes diferentes não deixam o saldo negativo', async t => {
  const a = await ambiente(t);
  const r = await Promise.all([ana, bia].map(quem => a.post({ produto_id: 1, quantidade: 4 }, randomUUID(), { quem })));
  assert.deepEqual(r.map(x => x.status).sort(), [201, 409]); assert.equal(a.estado.saldo, 1);
});

test('regressão: 404 sem o código do Estoque deixa o pedido pendente, sem recusá-lo', async t => {
  const a = await ambiente(t); a.estado.rotaErrada = true;
  const r = await a.post({ produto_id: 99, quantidade: 1 });
  assert.equal(r.status, 503); assert.equal(r.corpo.pedido.status, 'PENDENTE');
});

test('regressão: cada mudança de estado grava um evento, sem duplicar na repetição', async t => {
  const a = await comBanco(t); const chave = randomUUID();
  await a.post({ produto_id: 1, quantidade: 2 }, chave); await a.post({ produto_id: 1, quantidade: 2 }, chave);
  await a.post({ produto_id: 1, quantidade: 9 }); a.estado.indisponivel = true; await a.post({ produto_id: 1, quantidade: 1 });
  assert.deepEqual(a.tipos(), ['pedido.criado', 'pedido.confirmado', 'pedido.criado', 'pedido.recusado', 'pedido.criado', 'pedido.pendente']);
});

test('regressão: falha ao publicar mantém o evento na outbox para reenvio', async t => {
  const a = await comBanco(t); await a.post({ produto_id: 1, quantidade: 1 });
  let chamadas = 0; const recebidos = [];
  await assert.rejects(publicarPendentes(a.banco, null, async (c, e) => { if (++chamadas === 2) throw new Error('caiu'); recebidos.push(e.tipo); }));
  assert.deepEqual(a.tipos(), ['pedido.confirmado']);
  await publicarPendentes(a.banco, null, async (c, e) => { recebidos.push(e.tipo); });
  assert.deepEqual(recebidos, ['pedido.criado', 'pedido.confirmado']); assert.deepEqual(a.tipos(), []);
});

test('regressão: transação desfaz todas as gravações quando uma falha', async t => {
  const a = await comBanco(t);
  assert.throws(() => transacao(a.banco, () => {
    a.banco.prepare("INSERT INTO eventos_pedidos_outbox (evento_id, payload, criado_em) VALUES ('x', '{}', '')").run();
    throw new Error('falha');
  }));
  assert.deepEqual(a.tipos(), []);
});
