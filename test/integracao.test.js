// Os quatro serviços reais, ligados por HTTP. Só o Supabase e o RabbitMQ são substituídos.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } = require('node:fs');
const { spawnSync } = require('node:child_process');
const { tmpdir } = require('node:os');
const http = require('node:http');
const path = require('node:path');
const { par, bancoFalso, ouvir } = require('../servico-estoque/test/apoio');
const { criarApp: criarEstoque } = require('../servico-estoque/app');
const { criarAppPedidos } = require('../servico-pedidos/app');
const { pendentes, marcarPublicado } = require('../servico-pedidos/services/outbox');
const { criarMonitor, validar } = require('../servico-monitor/services/banco');
const { criarApp: criarAppMonitor } = require('../servico-monitor/app');
const { criarGateway } = require('../front/lib/app');

const SENHA = 'frase-longa-de-teste'; const ORIGEM = 'http://teste.local';
async function sistema(t) {
  const gw = par(); const ped = par(); const banco = bancoFalso(); const produto = banco.novo('Teclado', 10);
  const estoque = await ouvir(criarEstoque({ banco, chaveGateway: gw.publica, chavePedidos: ped.publica }));
  const appPedidos = criarAppPedidos({ estoqueUrl: estoque.base, arquivoBanco: ':memory:', chaveGateway: gw.publica, chavePropria: ped.privada, timeoutMs: 2000 });
  const sql = appPedidos.locals.banco; const pedidos = await ouvir(appPedidos);
  const m = criarMonitor(':memory:'); const monitor = await ouvir(criarAppMonitor(m, { conectado: true }, gw.publica));
  const g = criarGateway({ arquivoBanco: ':memory:', origens: [ORIGEM], chavePrivada: gw.privada, chaveTotp: randomBytes(32).toString('base64'), dormir: async () => {},
    limiteLogin: 1000, limiteCadastro: 1000, destinos: { estoque: estoque.base, pedidos: pedidos.base, monitor: monitor.base } });
  await new Promise(r => g.servidor.listen(0, '127.0.0.1', r));
  t.after(async () => {
    g.servidor.closeAllConnections(); await new Promise(r => g.servidor.close(r)); g.banco.close();
    for (const s of [pedidos, estoque, monitor]) await s.fechar();
    m.fechar();
  });
  // Faz o papel do RabbitMQ: entrega as duas outboxes ao Monitor, validando o contrato.
  let entregues = 0;
  const entregar = () => {
    for (const { id, evento } of pendentes(sql)) { const e = JSON.parse(JSON.stringify(evento)); validar('pedidos.eventos', e); m.registrar('pedidos.eventos', e); marcarPublicado(sql, id); }
    for (const { payload } of banco.t.eventos_estoque_outbox.slice(entregues)) { validar('estoque.eventos', payload); m.registrar('estoque.eventos', payload); entregues++; }
  };
  const req = (caminho, { corpo, cookie, chave } = {}) => new Promise((resolve, reject) => {
    const dados = corpo && JSON.stringify(corpo);
    const r = http.request({ port: g.servidor.address().port, host: '127.0.0.1', path: caminho, method: dados ? 'POST' : 'GET', headers: {
      Host: 'teste.local', Origin: ORIGEM, ...(dados && { 'Content-Type': 'application/json' }), ...(cookie && { Cookie: cookie }), ...(chave && { 'Idempotency-Key': chave })
    } }, res => { let x = ''; res.on('data', d => { x += d; }); res.on('end', () => resolve({ status: res.statusCode, texto: x, corpo: x ? JSON.parse(x) : null, cookie: res.headers['set-cookie']?.[0].split(';')[0] })); });
    r.on('error', reject); r.end(dados);
  });
  const entrar = async (email, papel) => {
    const id = await g.contas.cadastrar({ nome: 'Pessoa', email, senha: SENHA, papel, situacao: 'aprovado' });
    return { id, cookie: (await req('/api/login', { corpo: { email, senha: SENHA } })).cookie };
  };
  const comprar = (u, quantidade, chave = randomUUID(), produtoId = produto.public_id) => req('/api/pedidos', { cookie: u.cookie, chave, corpo: { produtoId, quantidade } });
  return { ...g, req, entrar, comprar, produto, entregar, sql, estoque, bancoEstoque: banco };
}
const limpar = ({ corpo: { instance, traceId, timestamp, ...resto }, status }) => ({ status, resto });

test('jornada: cadastro, aprovação, login, compra, repetição, recusa e monitor', async t => {
  const s = await sistema(t);
  assert.equal((await s.req('/api/cadastro', { corpo: { nome: 'Ana', email: 'ana@x.com', senha: SENHA } })).status, 202);
  assert.equal((await s.req('/api/login', { corpo: { email: 'ana@x.com', senha: SENHA } })).status, 403);
  const adm = await s.entrar('adm@x.com', 'admin'); const [pendente] = (await s.req('/api/usuarios', { cookie: adm.cookie })).corpo;
  assert.equal((await s.req(`/api/usuarios/${pendente.id}/situacao`, { cookie: adm.cookie, corpo: { de: 'pendente', para: 'aprovado' } })).status, 204);
  const ana = await s.req('/api/login', { corpo: { email: 'ana@x.com', senha: SENHA } }); const chave = randomUUID();
  const r = await s.comprar(ana, 2, chave); assert.equal(r.status, 201); assert.equal(r.corpo.totalCentavos, 2500);
  const rep = await s.comprar(ana, 2, chave); assert.equal(rep.status, 200); assert.equal(rep.corpo.id, r.corpo.id); assert.equal(s.produto.estoque, 8);
  const rec = await s.comprar(ana, 99); assert.equal(rec.status, 409); assert.equal(rec.corpo.pedido.status, 'RECUSADO'); s.entregar();
  const p = (await s.req('/api/painel', { cookie: ana.cookie })).corpo;
  assert.deepEqual(p.servicos, { estoque: true, pedidos: true, monitor: true, rabbitmq: true });
  assert.equal(p.resumo.OK, 1); assert.equal(p.resumo.RECUSADO, 1); assert.equal(p.produtos[0].saldo, 8);
  assert.equal(p.pedidos.find(x => x.pedidoId === r.corpo.id).situacao, 'OK');
});

test('BOLA ponta a ponta: Bia não vê nem altera nada da Ana, por nenhuma rota', async t => {
  const s = await sistema(t); const ana = await s.entrar('ana@x.com'); const bia = await s.entrar('bia@x.com'); const chave = randomUUID();
  const id = (await s.comprar(ana, 2, chave)).corpo.id; s.entregar();
  const antes = s.sql.prepare('SELECT * FROM pedidos WHERE id = ?').get(id);
  for (const base of ['/api/pedidos/', '/api/monitor/']) {
    const alheio = await s.req(base + id, { cookie: bia.cookie }); assert.equal(alheio.status, 404);
    for (const falso of [randomUUID(), '1', 'x', '%27']) assert.deepEqual(limpar(alheio), limpar(await s.req(base + falso, { cookie: bia.cookie })));
    assert.equal((await s.req(base + id, { cookie: ana.cookie })).status, 200);
  }
  for (const q of ['', '?limit=100', `?dono_id=${ana.id}`, `?usuario=${ana.id}`]) assert.deepEqual((await s.req('/api/pedidos' + q, { cookie: bia.cookie })).corpo, []);
  const painel = (await s.req('/api/painel', { cookie: bia.cookie })).corpo; assert.deepEqual(painel.pedidos, []); assert.equal(painel.resumo.OK, 0);
  for (const k of [chave, id]) { const r = await s.comprar(bia, 2, k); assert.equal(r.status, 201); assert.notEqual(r.corpo.id, id); }
  assert.deepEqual(s.sql.prepare('SELECT * FROM pedidos WHERE id = ?').get(id), antes);
});

test('papel admin vê pedidos de todos, repõe estoque e cadastra produto, com auditoria', async t => {
  const s = await sistema(t); const ana = await s.entrar('ana@x.com'); const adm = await s.entrar('adm@x.com', 'admin');
  const id = (await s.comprar(ana, 2)).corpo.id; s.entregar();
  assert.equal((await s.req('/api/pedidos/' + id, { cookie: adm.cookie })).status, 200); assert.equal((await s.req('/api/monitor/' + id, { cookie: adm.cookie })).status, 200);
  assert.equal((await s.req('/api/pedidos', { cookie: adm.cookie })).corpo.length, 1);
  const chave = randomUUID(); const entrada = () => s.req(`/api/produtos/${s.produto.public_id}/entrada`, { cookie: adm.cookie, chave, corpo: { quantidade: 5 } });
  assert.equal((await entrada()).corpo.saldo, 13); assert.equal((await entrada()).status, 200); assert.equal(s.produto.estoque, 13);
  const novo = await s.req('/api/produtos', { cookie: adm.cookie, corpo: { nome: 'Mouse', precoCentavos: 1999, saldo: 3 } }); assert.equal(novo.status, 201); assert.equal(novo.corpo.precoCentavos, 1999);
  const log = (await s.req('/api/auditoria', { cookie: adm.cookie })).corpo;
  for (const acao of ['estoque_entrada', 'produto_cadastrado']) for (const resultado of ['iniciado', 'ok']) assert.ok(log.some(l => l.acao === acao && l.resultado === resultado && l.usuarioId === adm.id));
  assert.ok(log.some(l => l.acao === 'pedido' && l.usuarioId === ana.id));
});

test('cliente não cadastra nem repõe, e nada muda', async t => {
  const s = await sistema(t); const ana = await s.entrar('ana@x.com');
  assert.equal((await s.req(`/api/produtos/${s.produto.public_id}/entrada`, { cookie: ana.cookie, chave: randomUUID(), corpo: { quantidade: 5 } })).status, 403);
  assert.equal((await s.req('/api/produtos', { cookie: ana.cookie, corpo: { nome: 'X', precoCentavos: 1, saldo: 1 } })).status, 403);
  assert.equal(s.produto.estoque, 10); assert.equal(s.bancoEstoque.t.produtos.length, 1);
});

test('a borda pública nunca expõe nem aceita ID sequencial', async t => {
  const s = await sistema(t); const ana = await s.entrar('ana@x.com'); const id = (await s.comprar(ana, 1)).corpo.id; s.entregar();
  for (const c of ['/api/produtos', `/api/produtos/${s.produto.public_id}`, '/api/painel', '/api/pedidos', `/api/pedidos/${id}`, `/api/monitor/${id}`]) {
    const r = await s.req(c, { cookie: ana.cookie }); assert.equal(r.status, 200, c); assert.doesNotMatch(r.texto, /"(produto_id|public_id|id)":\d|produto_id|custo_secreto|dono_id/, c);
  }
  for (const v of [1, '1']) assert.equal((await s.comprar(ana, 1, randomUUID(), v)).status, 400);
  assert.equal((await s.req('/api/produtos/1', { cookie: ana.cookie })).status, 404);
});

test('preço e dono enviados pelo navegador são recusados', async t => {
  const s = await sistema(t); const ana = await s.entrar('ana@x.com');
  for (const extra of [{ precoCentavos: 1 }, { totalCentavos: 0 }, { donoId: randomUUID() }, { papel: 'admin' }]) {
    const r = await s.req('/api/pedidos', { cookie: ana.cookie, chave: randomUUID(), corpo: { produtoId: s.produto.public_id, quantidade: 1, ...extra } });
    assert.equal(r.status, 400); assert.equal(r.corpo.invalidParams[0].name, Object.keys(extra)[0]);
  }
  assert.equal(s.produto.estoque, 10);
});

test('compras concorrentes de contas diferentes não vendem além do saldo', async t => {
  const s = await sistema(t); const contas = await Promise.all([1, 2, 3, 4].map(i => s.entrar(`u${i}@x.com`)));
  const r = await Promise.all(contas.map(u => s.comprar(u, 4)));
  assert.deepEqual(r.map(x => x.status).sort(), [201, 201, 409, 409]); assert.equal(s.produto.estoque, 2);
});

test('Estoque fora: pedido pendente, e a retomada com a mesma chave confirma', async t => {
  const s = await sistema(t); const ana = await s.entrar('ana@x.com'); const chave = randomUUID();
  const rpc = s.bancoEstoque.rpc; s.bancoEstoque.rpc = async () => ({ error: { message: 'fora' } });
  const r = await s.comprar(ana, 1, chave); assert.equal(r.status, 503); assert.equal(r.corpo.pedido.status, 'PENDENTE'); s.bancoEstoque.rpc = rpc;
  const ok = await s.comprar(ana, 1, chave); assert.equal(ok.status, 200); assert.equal(ok.corpo.id, r.corpo.pedido.id); assert.equal(s.produto.estoque, 9);
});

test('sessão encerrada perde acesso imediato a todos os serviços', async t => {
  const s = await sistema(t); const ana = await s.entrar('ana@x.com'); await s.req('/api/logout', { cookie: ana.cookie, corpo: {} });
  for (const c of ['painel', 'pedidos', 'produtos']) assert.equal((await s.req('/api/' + c, { cookie: ana.cookie })).status, 401);
  assert.equal((await s.comprar(ana, 1)).status, 401); assert.equal(s.produto.estoque, 10);
});

test('núcleo de segurança é idêntico nos quatro serviços', () => {
  const ler = p => readFileSync(path.join(__dirname, '..', p, 'config', 'seguranca.js'), 'utf8').replace(/\r\n/g, '\n');
  for (const p of ['servico-pedidos', 'servico-monitor', 'front']) assert.equal(ler(p), ler('servico-estoque'), p);
});

test('gerador de chaves: coerente, idempotente, não mostra segredos nem apaga o que existe', t => {
  const raiz = mkdtempSync(path.join(tmpdir(), 'chaves-')); t.after(() => rmSync(raiz, { recursive: true }));
  const pastas = ['front', 'servico-estoque', 'servico-pedidos', 'servico-monitor'];
  for (const p of pastas) { mkdirSync(path.join(raiz, p)); writeFileSync(path.join(raiz, p, '.env'), p === 'servico-estoque' ? 'SUPABASE_KEY=mantido' : ''); }
  const rodar = () => spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'gerar-chaves.js')], { env: { ...process.env, RAIZ_CHAVES: raiz }, encoding: 'utf8' });
  const ler = () => pastas.map(p => readFileSync(path.join(raiz, p, '.env'), 'utf8')); const r = rodar(); assert.equal(r.status, 0, r.stderr); const antes = ler();
  for (const linha of antes.join('\n').split('\n')) { const v = linha.slice(linha.indexOf('=') + 1); if (v.length > 20) assert.ok(!r.stdout.includes(v)); }
  assert.match(antes[1], /^SUPABASE_KEY=mantido\n/); assert.equal(rodar().status, 0); assert.deepEqual(ler(), antes);
  const env = require('node:util').parseEnv; const [f, e, , mon] = antes.map(x => env(x)); assert.equal(e.CHAVE_PUBLICA_GATEWAY, mon.CHAVE_PUBLICA_GATEWAY); assert.ok(f.CHAVE_PRIVADA_GATEWAY && f.CHAVE_TOTP);
});

test('higiene: .env, bancos e dependências ficam fora do repositório e das imagens', () => {
  const git = readFileSync(path.join(__dirname, '..', '.gitignore'), 'utf8'); for (const x of ['.env', 'node_modules/', 'dados/', '*.sqlite']) assert.ok(git.split(/\r?\n/).includes(x), x);
  for (const p of ['servico-estoque', 'servico-pedidos', 'servico-monitor', 'front']) {
    const d = readFileSync(path.join(__dirname, '..', p, '.dockerignore'), 'utf8'); for (const x of ['.env', 'dados', 'test']) assert.ok(d.split(/\r?\n/).includes(x), `${p} ${x}`);
    assert.match(readFileSync(path.join(__dirname, '..', p, 'Dockerfile'), 'utf8'), /^USER node$/m);
  }
});
