const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { par, bancoFalso, ouvir, credencial, req, conferirProblema } = require('./apoio');
const { criarApp } = require('../app');
const { paraCentavos, paraDecimal } = require('../services/dinheiro');
const seg = require('../config/seguranca');

const gw = par(); const ped = par(); const intruso = par();
async function ambiente(t) {
  const banco = bancoFalso(); const produto = banco.novo('Teclado', 5);
  const s = await ouvir(criarApp({ banco, chaveGateway: gw.publica, chavePedidos: ped.publica }));
  t.after(() => s.fechar());
  return { banco, produto, base: s.base, admin: credencial(gw.privada, { aud: 'estoque' }), cliente: credencial(gw.privada, { aud: 'estoque', papel: 'cliente' }),
    servico: credencial(ped.privada, { iss: 'pedidos', aud: 'estoque', sub: 'pedidos', papel: 'servico' }) };
}
const rotas = [
  ['GET', '/produtos'], ['GET', '/produtos/1'], ['GET', `/produtos/publico/${randomUUID()}`], ['POST', '/produtos', {}],
  ['POST', '/produtos/1/movimentar', { tipo: 'ENTRADA', quantidade: 1 }], ['DELETE', '/produtos/1'], ['GET', '/rota-inexistente'], ['GET', '/fornecedores']
];

test('toda rota não pública responde 401 a anônimo e não altera nada', async t => {
  const a = await ambiente(t);
  for (const [metodo, caminho, corpo] of rotas) conferirProblema(assert, await req(a.base + caminho, { metodo, corpo }), 401);
  assert.equal(a.banco.t.produtos.length, 1); assert.equal(a.produto.estoque, 5);
});

test('credenciais forjadas, vencidas, de outro serviço ou com papel indevido são recusadas', async t => {
  const a = await ambiente(t); const u = randomUUID();
  const emitir = (chave, dados, agora) => `Bearer ${seg.emitirToken(seg.chavePrivada(chave), { iss: 'gateway', aud: 'estoque', sub: u, papel: 'admin', ...dados }, agora)}`;
  const bom = emitir(gw.privada, {}); const [corpo, assinatura] = bom.slice(7).split('.');
  const alterado = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(corpo, 'base64url')), sub: randomUUID() })).toString('base64url');
  const casos = {
    outraChave: emitir(intruso.privada, {}), outroDestino: emitir(gw.privada, { aud: 'pedidos' }), vencida: emitir(gw.privada, {}, Date.now() - 31000),
    longaDemais: emitir(gw.privada, {}, Date.now() + 3600000), emissorDesconhecido: emitir(gw.privada, { iss: '__proto__' }),
    pedidosFingindoAdmin: emitir(ped.privada, { iss: 'pedidos' }), gatewayFingindoServico: emitir(gw.privada, { papel: 'servico', sub: 'gateway' }),
    papelInventado: emitir(gw.privada, { papel: 'root' }), semUuid: emitir(gw.privada, { sub: 'admin' }),
    corpoAlterado: `Bearer ${alterado}.${assinatura}`, semAssinatura: `Bearer ${corpo}.`, lixo: 'Bearer a.b', basico: 'Basic YTpi'
  };
  for (const [nome, auth] of Object.entries(casos)) assert.equal((await req(a.base + '/produtos', { auth })).status, 401, nome);
  assert.equal((await req(a.base + '/produtos', { auth: bom })).status, 200);
});

test('cliente recebe 403 nas operações de admin e o estoque não muda', async t => {
  const a = await ambiente(t);
  for (const [metodo, caminho, corpo] of rotas.slice(3, 6)) conferirProblema(assert, await req(a.base + caminho, { metodo, corpo, auth: a.cliente }), 403);
  assert.equal(a.banco.t.produtos.length, 1); assert.equal(a.produto.estoque, 5);
});

test('serviço de Pedidos só dá baixa: não repõe, cadastra nem apaga', async t => {
  const a = await ambiente(t); const auth = a.servico;
  conferirProblema(assert, await req(a.base + '/produtos/1/movimentar', { auth, corpo: { tipo: 'ENTRADA', quantidade: 1 } }), 403);
  conferirProblema(assert, await req(a.base + '/produtos', { auth, corpo: {} }), 403);
  conferirProblema(assert, await req(a.base + '/produtos/1', { auth, metodo: 'DELETE' }), 403);
  assert.equal(a.produto.estoque, 5);
  assert.equal((await req(a.base + '/produtos/1/movimentar', { auth, corpo: { tipo: 'SAIDA', quantidade: 2 } })).status, 200);
  assert.equal(a.produto.estoque, 3);
});

test('papel admin funciona: cadastra, repõe e apaga', async t => {
  const a = await ambiente(t); const auth = a.admin;
  const r = await req(a.base + '/produtos', { auth, corpo: { nome: ' Mouse ', preco_centavos: 1999, estoque: 4 } });
  assert.equal(r.status, 201); assert.equal(r.corpo.nome, 'Mouse'); assert.equal(r.corpo.preco_centavos, 1999);
  assert.equal(a.banco.t.produtos[1].preco, '19.99');
  assert.equal((await req(`${a.base}/produtos/${r.corpo.id}/movimentar`, { auth, corpo: { tipo: 'ENTRADA', quantidade: 5 } })).corpo.evento.saldoAtual, 9);
  assert.equal((await req(`${a.base}/produtos/${r.corpo.id}`, { auth, metodo: 'DELETE' })).status, 204);
  assert.equal(a.banco.t.produtos.length, 1);
});

test('DTO expõe somente os campos prometidos', async t => {
  const a = await ambiente(t);
  for (const caminho of ['/produtos/1', `/produtos/publico/${a.produto.public_id}`]) {
    const r = await req(a.base + caminho, { auth: a.cliente });
    assert.deepEqual(Object.keys(r.corpo).sort(), ['disponivel', 'estoque', 'estoque_minimo', 'id', 'nome', 'preco_centavos', 'public_id']);
  }
});

test('mass assignment, tipos errados e limites são recusados com invalidParams', async t => {
  const a = await ambiente(t); const bom = { nome: 'A', preco_centavos: 1, estoque: 1 };
  for (const [campo, extra] of [['id', { id: 99 }], ['public_id', { public_id: randomUUID() }], ['nome', { nome: '' }], ['nome', { nome: 'x'.repeat(81) }],
    ['preco_centavos', { preco_centavos: 1.5 }], ['preco_centavos', { preco_centavos: -1 }], ['estoque', { estoque: '1' }], ['estoque', { estoque: 2147483648 }]]) {
    const r = await req(a.base + '/produtos', { auth: a.admin, corpo: { ...bom, ...extra } });
    conferirProblema(assert, r, 400); assert.ok(r.corpo.invalidParams.some(p => p.name === campo), campo);
  }
  for (const corpo of [{ tipo: 'SAIDA', quantidade: 1.5 }, { tipo: 'SAIDA', quantidade: 0 }, { tipo: 'X', quantidade: 1 }, { tipo: 'SAIDA', quantidade: 1, saldo: 9 }]) {
    conferirProblema(assert, await req(a.base + '/produtos/1/movimentar', { auth: a.admin, corpo }), 400);
  }
  conferirProblema(assert, await req(a.base + '/produtos/1/movimentar', { auth: a.admin, corpo: { tipo: 'SAIDA', quantidade: 1 }, chave: 'invalida' }), 400);
  assert.equal(a.produto.estoque, 5); assert.equal(a.banco.t.produtos.length, 1);
});

test('corpo grande, profundo, malformado ou de outro tipo é recusado', async t => {
  const a = await ambiente(t); const auth = a.admin; const url = a.base + '/produtos';
  conferirProblema(assert, await req(url, { auth, corpo: { nome: 'x'.repeat(11000) } }), 413);
  conferirProblema(assert, await req(url, { auth, bruto: '['.repeat(500) + ']'.repeat(500) }), 400);
  const fundo = await req(url, { auth, bruto: '{"a":{"a":{"a":{"a":{"a":{"a":{}}}}}}}' });
  conferirProblema(assert, fundo, 400); assert.match(fundo.corpo.detail, /níveis/);
  conferirProblema(assert, await req(url, { auth, bruto: '{' }), 400);
  conferirProblema(assert, await req(url, { auth, bruto: 'a=1', tipo: 'application/x-www-form-urlencoded' }), 415);
});

test('paginação tem teto e parâmetro inválido vira 400', async t => {
  const a = await ambiente(t);
  for (const q of ['limit=101', 'limit=0', 'limit=abc', 'page=0', 'page=-1', 'limit=1&limit=2']) {
    conferirProblema(assert, await req(`${a.base}/produtos?${q}`, { auth: a.cliente }), 400);
  }
  a.banco.novo('B', 1);
  assert.equal((await req(`${a.base}/produtos?limit=1&page=2`, { auth: a.cliente })).corpo.length, 1);
});

test('erro de banco vira 503 sem vazar SQL, tabela ou credencial', async t => {
  const a = await ambiente(t); a.banco.estado.fora = true;
  for (const c of ['/produtos', '/produtos/1', '/readyz']) {
    const r = await req(a.base + c, { auth: a.cliente });
    conferirProblema(assert, r, 503); assert.doesNotMatch(r.texto, /SELECT|secreto|tabela|amqps|senha/);
  }
});

test('regressão: consulta individual, 404 com código e 400 para ID inválido', async t => {
  const a = await ambiente(t); const auth = a.cliente;
  assert.equal((await req(a.base + '/produtos/1', { auth })).corpo.estoque, 5);
  const r = await req(a.base + '/produtos/2', { auth });
  conferirProblema(assert, r, 404); assert.equal(r.corpo.codigo, 'PRODUTO_NAO_ENCONTRADO');
  for (const id of ['abc', '0', '-1', '99999999999999999999']) conferirProblema(assert, await req(`${a.base}/produtos/${id}`, { auth }), 400);
});

test('regressão: repetir movimentação com a mesma chave não desconta de novo', async t => {
  const a = await ambiente(t); const chave = randomUUID(); const url = a.base + '/produtos/1/movimentar';
  const corpo = { tipo: 'SAIDA', quantidade: 2 };
  for (const r of await Promise.all([1, 2].map(() => req(url, { auth: a.servico, corpo, chave })))) {
    assert.equal(r.status, 200); assert.equal(r.corpo.evento.eventoId, chave);
  }
  assert.equal(a.produto.estoque, 3);
  conferirProblema(assert, await req(url, { auth: a.servico, corpo: { ...corpo, quantidade: 1 }, chave }), 409);
  conferirProblema(assert, await req(url, { auth: a.servico, corpo: { ...corpo, quantidade: 4 } }), 409);
  assert.equal(a.produto.estoque, 3);
});

test('regressão: repetição conhecida nem chega a movimentar de novo', async t => {
  const a = await ambiente(t); const chave = randomUUID(); const url = a.base + '/produtos/1/movimentar'; const corpo = { tipo: 'SAIDA', quantidade: 2 };
  await req(url, { auth: a.servico, corpo, chave });
  let chamadas = 0; a.banco.rpc = async () => { chamadas++; return { error: { code: 'XX000' } }; };
  assert.equal((await req(url, { auth: a.servico, corpo, chave })).status, 200); assert.equal(chamadas, 0);
});

test('regressão: quem perde a corrida pela mesma chave recebe a baixa já feita', async t => {
  const a = await ambiente(t); const chave = randomUUID(); const rpc = a.banco.rpc;
  // Outra requisição igual conclui entre a conferência e a movimentação desta.
  a.banco.rpc = async (n, p) => { await rpc(n, p); return rpc(n, p); };
  const r = await req(a.base + '/produtos/1/movimentar', { auth: a.servico, corpo: { tipo: 'SAIDA', quantidade: 2 }, chave });
  assert.equal(r.status, 200); assert.equal(r.corpo.evento.eventoId, chave); assert.equal(a.produto.estoque, 3);
});

test('regressão: consumidor aceita UUID de qualquer versão, como a API', () => {
  const { validarEvento } = require('../services/consumidor');
  const evento = eventoId => ({ eventoId, produtoId: 1, nomeProduto: 'Teclado', tipo: 'SAIDA', quantidadeMovimentada: 1,
    saldoAnterior: 5, saldoAtual: 4, estoqueMinimo: 5, timestamp: new Date().toISOString() });
  for (const id of [randomUUID(), '0190b3c4-7d2e-7a10-8f00-1234567890ab', 'd9428888-122b-11e1-b85c-61cd3cbb3210']) validarEvento(evento(id));
  assert.throws(() => validarEvento(evento('invalido')));
});

test('dinheiro é exato, sem ponto flutuante', () => {
  for (const [v, c] of [[12.5, 1250], ['0.29', 29], [1.15, 115], [99999999.99, 9999999999], [0, 0], ['10.00', 1000], [4.35, 435]]) assert.equal(paraCentavos(v), c);
  for (const v of ['1e3', -1, '1.234', NaN, null]) assert.throws(() => paraCentavos(v));
  for (const [c, d] of [[1, '0.01'], [29, '0.29'], [1250, '12.50'], [0, '0.00']]) assert.equal(paraDecimal(c), d);
});

test('logs ocultam senha, token, cookie, e-mail e credenciais de conexão', () => {
  const s = JSON.stringify(seg.redigir({ senha: 'S1', a: { token: 'S2', cookie: 'S3', authorization: 'S4', email: 'S5' }, SUPABASE_KEY: 'S6', lista: [{ password: 'S7' }],
    erro: new Error('falha amqps://usuario:S8@host/v\nstack S9'), chave: 'sb_secret_S10', msg: 'veio sb_secret_S11' }));
  assert.doesNotMatch(s, /S\d/);
  assert.equal(seg.sanitizar('x'.repeat(999)).length, 300);
});

test('configuração ausente ou insegura impede a inicialização', () => {
  assert.throws(() => seg.exigirEnv(['A'], {}), /A/);
  assert.throws(() => criarApp({ banco: bancoFalso(), chaveGateway: undefined, chavePedidos: ped.publica }));
  assert.throws(() => seg.exigirTls({ NODE_ENV: 'production', RABBITMQ_URL: 'amqp://x' }), /amqps/);
  assert.throws(() => seg.exigirTls({ NODE_ENV: 'production', RABBITMQ_URL: 'amqps://x', SUPABASE_URL: 'http://x' }), /https/);
  assert.throws(() => seg.exigirTls({ NODE_ENV: 'production', RABBITMQ_URL: 'amqps://x', NODE_TLS_REJECT_UNAUTHORIZED: '0' }), /TLS/);
  seg.exigirTls({ NODE_ENV: 'production', RABBITMQ_URL: 'amqps://x', SUPABASE_URL: 'https://x' });
});

test('cabeçalhos de segurança e health público mínimo', async t => {
  const a = await ambiente(t); const r = await req(a.base + '/healthz');
  assert.deepEqual(r.corpo, { status: 'vivo' });
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff'); assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(r.headers.get('x-powered-by'), null); assert.equal(r.headers.get('access-control-allow-origin'), null);
  assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'none'/);
});
