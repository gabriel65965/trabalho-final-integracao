const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { randomBytes, generateKeyPairSync, createHash } = require('node:crypto');
const { readdirSync, readFileSync } = require('node:fs');
const path = require('node:path');
const { criarGateway } = require('../lib/app');
const { abrirBanco } = require('../lib/banco');
const { gerarHash, conferir } = require('../lib/senha');
const totp = require('../lib/totp');
const { criarLimite, criarAtraso } = require('../lib/limites');

const chave = generateKeyPairSync('ed25519').privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
const chaveTotp = randomBytes(32).toString('base64');
const ORIGEM = 'http://teste.local';
const SENHA = 'frase-longa-de-teste';

async function ambiente(t, extra = {}) {
  const relogio = { t: Date.now() }; const esperas = [];
  const g = criarGateway({
    arquivoBanco: ':memory:', origens: [ORIGEM], chavePrivada: chave, chaveTotp, agora: () => relogio.t, dormir: async ms => { esperas.push(ms); },
    destinos: { estoque: 'http://127.0.0.1:9', pedidos: 'http://127.0.0.1:9', monitor: 'http://127.0.0.1:9' }, limiteLogin: 1000, limiteCadastro: 1000, limiteGeral: 5000, ...extra
  });
  await new Promise(r => g.servidor.listen(0, '127.0.0.1', r));
  t.after(async () => { g.servidor.closeAllConnections(); await new Promise(r => g.servidor.close(r)); g.banco.close(); });
  // http.request, e não fetch: os testes precisam controlar Host, Origin e Cookie.
  const req = (caminho, { corpo, cookie, origem = ORIGEM, host = new URL(ORIGEM).host, headers = {}, metodo, bruto } = {}) => new Promise((resolve, reject) => {
    const dados = bruto ?? (corpo && JSON.stringify(corpo));
    const r = http.request({ port: g.servidor.address().port, host: '127.0.0.1', path: caminho, method: metodo || (dados !== undefined ? 'POST' : 'GET'),
      headers: { Host: host, ...(dados !== undefined && { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(dados) }), ...(origem && { Origin: origem }), ...(cookie && { Cookie: cookie }), ...headers } }, res => {
      let texto = ''; res.on('data', d => { texto += d; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, texto, corpo: /json/.test(res.headers['content-type'] || '') ? JSON.parse(texto) : null, cookie: res.headers['set-cookie']?.[0] }));
    });
    r.on('error', reject); r.end(dados);
  });
  const criar = (email, papel = 'cliente', t2 = null) => g.contas.cadastrar({ nome: 'Pessoa', email, senha: SENHA, papel, totp: t2, situacao: 'aprovado' });
  const entrar = async (email, ex = {}, opc = {}) => { const r = await req('/api/login', { corpo: { email, senha: SENHA, ...ex }, ...opc }); return { ...r, cookie: r.cookie?.split(';')[0], bruto: r.cookie }; };
  return { ...g, req, criar, entrar, relogio, esperas };
}
function problema(r, status) {
  assert.equal(r.status, status, r.texto); assert.match(r.headers['content-type'], /^application\/problem\+json/);
  for (const c of ['type', 'title', 'status', 'detail', 'instance', 'traceId', 'timestamp']) assert.ok(r.corpo[c], c);
}

test('login: cookie HttpOnly e SameSite, sem token no corpo', async t => {
  const a = await ambiente(t); await a.criar('ana@x.com'); const r = await a.entrar('ANA@x.com ');
  assert.equal(r.status, 200); assert.deepEqual(r.corpo, { nome: 'Pessoa', papel: 'cliente' });
  assert.match(r.bruto, /^sessao=[\w-]{43}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=28800$/);
  assert.ok(!r.texto.includes(r.cookie.split('=')[1]));
  assert.equal((await a.req('/api/sessao', { cookie: r.cookie })).status, 200);
});

test('produção: cookie __Host- Secure, HSTS, origem https obrigatória e admin sem segundo fator bloqueado', async t => {
  const origem = 'https://loja.example';
  const a = await ambiente(t, { producao: true, origens: [origem] }); await a.criar('ana@x.com'); await a.criar('adm@x.com', 'admin');
  const opc = { origem, host: 'loja.example' }; const r = await a.entrar('ana@x.com', {}, opc);
  assert.match(r.bruto, /^__Host-sessao=.*; Secure$/); assert.match(r.headers['strict-transport-security'], /max-age=31536000/);
  problema(await a.entrar('adm@x.com', {}, opc), 403);
  assert.throws(() => criarGateway({ producao: true, origens: ['http://x'], chavePrivada: chave, chaveTotp, destinos: {} }), /https/);
});

test('fail-closed: sem chave o gateway não sobe', () => {
  const bom = { arquivoBanco: ':memory:', origens: [ORIGEM], chavePrivada: chave, chaveTotp, destinos: {} };
  for (const c of ['chavePrivada', 'chaveTotp', 'origens', 'destinos']) assert.throws(() => criarGateway({ ...bom, [c]: undefined }), new RegExp(c));
  assert.throws(() => criarGateway({ ...bom, chaveTotp: 'curta' }), /32 bytes/);
});

test('anônimo: 401 em toda rota não pública, inclusive inexistente', async t => {
  const a = await ambiente(t);
  for (const c of ['sessao', 'painel', 'produtos', 'produtos/x', 'pedidos', 'pedidos/x', 'monitor/x', 'auditoria', 'usuarios', 'nada', '../.env']) problema(await a.req('/api/' + c), 401);
  for (const c of ['produtos', 'pedidos', 'produtos/x/entrada', 'logout', 'logout-todos', 'senha', 'conta/excluir', 'usuarios/x/situacao', 'nada']) problema(await a.req('/api/' + c, { corpo: {} }), 401);
  for (const cookie of ['sessao=', 'sessao=x', `sessao=${'A'.repeat(43)}`, "sessao=' OR 1=1--"]) problema(await a.req('/api/sessao', { cookie }), 401);
  for (const c of ['/.env', '/lib/app.js', '/..%2f.env', '/server.js', '/dados/identidade.sqlite']) assert.equal((await a.req(c)).status, 401);
});

test('papel: cliente recebe 403 nas rotas de admin, mantém a sessão e o fato é auditado; admin acessa', async t => {
  const a = await ambiente(t); await a.criar('ana@x.com'); await a.criar('adm@x.com', 'admin');
  const { cookie } = await a.entrar('ana@x.com');
  problema(await a.req('/api/auditoria', { cookie }), 403);
  problema(await a.req('/api/produtos', { cookie, corpo: { nome: 'x', precoCentavos: 1, saldo: 1 } }), 403);
  problema(await a.req('/api/produtos/x/entrada', { cookie, corpo: { quantidade: 1 } }), 403);
  assert.equal((await a.req('/api/sessao', { cookie })).status, 200);
  const adm = await a.entrar('adm@x.com'); const r = await a.req('/api/auditoria', { cookie: adm.cookie });
  assert.equal(r.status, 200); assert.equal(r.corpo.filter(x => x.acao === 'acesso_negado').length, 3);
});

test('escalada: cadastro não aceita papel e rebaixamento vale na próxima requisição', async t => {
  const a = await ambiente(t);
  for (const extra of [{ papel: 'admin' }, { id: 'x' }, { totp: null }, { situacao: 'aprovado' }]) problema(await a.req('/api/cadastro', { corpo: { nome: 'Eva', email: 'eva@x.com', senha: SENHA, ...extra } }), 400);
  assert.equal(a.banco.prepare('SELECT count(*) AS n FROM usuarios').get().n, 0);
  await a.req('/api/cadastro', { corpo: { nome: 'Eva', email: 'eva@x.com', senha: SENHA } });
  assert.equal(a.banco.prepare('SELECT papel FROM usuarios').get().papel, 'cliente');
  await a.criar('adm@x.com', 'admin'); const { cookie } = await a.entrar('adm@x.com');
  a.banco.prepare("UPDATE usuarios SET papel = 'cliente' WHERE email = 'adm@x.com'").run();
  problema(await a.req('/api/auditoria', { cookie }), 403);
});

test('CSRF: escrita sem origem ou de outra origem é recusada e não tem efeito', async t => {
  const a = await ambiente(t); await a.criar('ana@x.com'); const { cookie } = await a.entrar('ana@x.com');
  for (const origem of [null, 'null', 'http://mau.com', `${ORIGEM}.mau.com`, 'https://teste.local']) {
    problema(await a.req('/api/logout', { corpo: {}, cookie, origem }), 403);
    problema(await a.req('/api/login', { corpo: { email: 'ana@x.com', senha: SENHA }, origem }), 403);
    problema(await a.req('/api/cadastro', { corpo: { nome: 'Zé', email: 'z@x.com', senha: SENHA }, origem }), 403);
  }
  assert.equal((await a.req('/api/sessao', { cookie })).status, 200); assert.equal(a.banco.prepare('SELECT count(*) AS n FROM usuarios').get().n, 1);
  problema(await a.req('/api/logout', { bruto: '{}', cookie, headers: { 'Content-Type': 'text/plain' } }), 415);
});

test('CORS e DNS rebinding: nenhuma origem liberada e Host estranho recusado', async t => {
  const a = await ambiente(t);
  problema(await a.req('/api/sessao', { host: 'mau.com' }), 400); assert.equal((await a.req('/', { host: 'mau.com' })).status, 400);
  assert.equal((await a.req('/', { origem: 'http://mau.com' })).headers['access-control-allow-origin'], undefined);
});

test('cabeçalhos: CSP sem inline, nosniff, anti-frame, no-store', async t => {
  const a = await ambiente(t);
  for (const c of ['/', '/login', '/api.js', '/api/sessao']) {
    const { headers: h } = await a.req(c);
    assert.match(h['content-security-policy'], /default-src 'none'; script-src 'self'/); assert.doesNotMatch(h['content-security-policy'], /unsafe|\*/);
    assert.match(h['content-security-policy'], /frame-ancestors 'none'/); assert.equal(h['x-content-type-options'], 'nosniff'); assert.equal(h['x-frame-options'], 'DENY');
    assert.equal(h['cache-control'], 'no-store'); assert.equal(h['referrer-policy'], 'strict-origin-when-cross-origin');
  }
});

test('logout invalida no servidor: cookie copiado deixa de valer', async t => {
  const a = await ambiente(t); await a.criar('ana@x.com'); const { cookie } = await a.entrar('ana@x.com');
  const r = await a.req('/api/logout', { corpo: {}, cookie }); assert.equal(r.status, 204); assert.match(r.cookie, /sessao=;.*HttpOnly.*Max-Age=0/);
  problema(await a.req('/api/sessao', { cookie }), 401);
});

test('sair de todos os aparelhos derruba só as sessões da própria conta', async t => {
  const a = await ambiente(t); await a.criar('ana@x.com'); await a.criar('bia@x.com');
  const s1 = await a.entrar('ana@x.com'); const s2 = await a.entrar('ana@x.com'); const b = await a.entrar('bia@x.com');
  await a.req('/api/logout-todos', { corpo: {}, cookie: s1.cookie });
  for (const s of [s1, s2]) problema(await a.req('/api/sessao', { cookie: s.cookie }), 401);
  assert.equal((await a.req('/api/sessao', { cookie: b.cookie })).status, 200);
});

test('troca de senha exige a atual, derruba todas as sessões e invalida a antiga', async t => {
  const a = await ambiente(t); await a.criar('ana@x.com'); const s1 = await a.entrar('ana@x.com'); const s2 = await a.entrar('ana@x.com');
  problema(await a.req('/api/senha', { cookie: s1.cookie, corpo: { senha: 'errada', senhaNova: 'outra-frase-longa' } }), 400);
  problema(await a.req('/api/senha', { cookie: s1.cookie, corpo: { senha: SENHA, senhaNova: 'curta' } }), 400);
  assert.equal((await a.req('/api/sessao', { cookie: s2.cookie })).status, 200);
  assert.equal((await a.req('/api/senha', { cookie: s1.cookie, corpo: { senha: SENHA, senhaNova: 'outra-frase-longa' } })).status, 204);
  for (const s of [s1, s2]) problema(await a.req('/api/sessao', { cookie: s.cookie }), 401);
  problema(await a.entrar('ana@x.com'), 401); assert.equal((await a.entrar('ana@x.com', { senha: 'outra-frase-longa' })).status, 200);
});

test('sessão expira por ociosidade e por idade; o painel automático não a prolonga', async t => {
  const a = await ambiente(t); await a.criar('ana@x.com'); const MIN = 60000; const { cookie } = await a.entrar('ana@x.com');
  a.relogio.t += 29 * MIN; assert.equal((await a.req('/api/painel', { cookie })).status, 200);
  a.relogio.t += 2 * MIN; problema(await a.req('/api/sessao', { cookie }), 401);
  const n = await a.entrar('ana@x.com');
  for (let i = 0; i < 24; i++) { assert.equal((await a.req('/api/sessao', { cookie: n.cookie })).status, 200, String(i)); a.relogio.t += 20 * MIN; }
  problema(await a.req('/api/sessao', { cookie: n.cookie }), 401);
});

test('fixação de sessão: login gera token novo e descarta o anterior', async t => {
  const a = await ambiente(t); await a.criar('ana@x.com'); const s1 = await a.entrar('ana@x.com');
  const s2 = await a.entrar('ana@x.com', {}, { cookie: s1.cookie });
  assert.notEqual(s1.cookie, s2.cookie); problema(await a.req('/api/sessao', { cookie: s1.cookie }), 401);
});

test('banco guarda só hash de sessão e de senha', async t => {
  const a = await ambiente(t); await a.criar('ana@x.com'); const token = (await a.entrar('ana@x.com')).cookie.split('=')[1];
  const tudo = JSON.stringify(['usuarios', 'sessoes', 'auditoria'].map(n => a.banco.prepare(`SELECT * FROM ${n}`).all()));
  assert.ok(!tudo.includes(token)); assert.ok(!tudo.includes(SENHA));
  assert.ok(tudo.includes(createHash('sha256').update(token).digest('hex'))); assert.match(tudo, /argon2id\$/);
});

test('enumeração: senha errada e conta inexistente respondem igual; cadastro repetido também', async t => {
  const a = await ambiente(t); await a.criar('ana@x.com');
  const limpar = ({ corpo: { traceId, timestamp, ...resto }, status, cookie }) => ({ status, cookie, resto });
  const r1 = await a.entrar('ana@x.com', { senha: 'senha-errada-aqui' }); const r2 = await a.entrar('ninguem@x.com');
  problema(r1, 401); assert.deepEqual(limpar(r1), limpar(r2));
  const antes = a.banco.prepare('SELECT * FROM usuarios').all();
  const c = email => a.req('/api/cadastro', { corpo: { nome: 'Outra', email, senha: 'tentativa-de-troca' } });
  const c1 = await c('ana@x.com'); assert.deepEqual(a.banco.prepare('SELECT * FROM usuarios').all(), antes);
  const c2 = await c('nova@x.com'); assert.equal(c1.status, 202); assert.equal(c1.texto, c2.texto);
});

test('limite por IP: 429 com Retry-After, e X-Forwarded-For forjado não escapa', async t => {
  const a = await ambiente(t, { limiteLogin: 3 }); await a.criar('ana@x.com');
  for (let i = 0; i < 3; i++) problema(await a.entrar(`u${i}@x.com`), 401);
  const r = await a.entrar('ana@x.com', {}, { headers: { 'X-Forwarded-For': '8.8.8.8' } });
  problema(r, 429); assert.ok(Number(r.headers['retry-after']) > 0);
  a.relogio.t += 900001; assert.equal((await a.entrar('ana@x.com')).status, 200);
});

test('proxy confiável: o IP vem do último salto não confiável, não do que o cliente escreveu', async t => {
  const a = await ambiente(t, { limiteLogin: 1, proxies: ['127.0.0.1'] });
  const tentar = xff => a.entrar('n@x.com', {}, { headers: { 'X-Forwarded-For': xff } });
  problema(await tentar('1.1.1.1, 9.9.9.9'), 401); problema(await tentar('2.2.2.2, 9.9.9.9'), 429); problema(await tentar('1.1.1.1, 7.7.7.7'), 401);
});

test('limite por conta: atraso crescente com teto, sem nunca trancar o dono', async t => {
  const a = await ambiente(t); await a.criar('ana@x.com');
  for (let i = 0; i < 12; i++) problema(await a.entrar('ana@x.com', { senha: 'senha-errada-aqui' }), 401);
  assert.ok(a.esperas.at(-1) === 4000 && a.esperas[0] === 0 && a.esperas[4] > a.esperas[3]);
  assert.equal((await a.entrar('ana@x.com')).status, 200);
  await a.entrar('ana@x.com'); assert.equal(a.esperas.at(-1), 0);
});

test('limite geral e de cadastro devolvem 429', async t => {
  const a = await ambiente(t, { limiteCadastro: 1 }); const c = i => a.req('/api/cadastro', { corpo: { nome: 'Zé', email: `z${i}@x.com`, senha: SENHA } });
  assert.equal((await c(1)).status, 202); problema(await c(2), 429);
  const b = await ambiente(t, { limiteGeral: 2 }); await b.req('/'); await b.req('/'); problema(await b.req('/'), 429);
});

test('troca de senha e exclusão sofrem os mesmos limites do login', async t => {
  const a = await ambiente(t, { limiteLogin: 3 }); await a.criar('ana@x.com'); const { cookie } = await a.entrar('ana@x.com');
  for (let i = 0; i < 2; i++) problema(await a.req('/api/conta/excluir', { cookie, corpo: { senha: 'errada' } }), 400);
  problema(await a.req('/api/senha', { cookie, corpo: { senha: 'errada', senhaNova: 'outra-frase-longa' } }), 429);
});

test('segundo fator: exigido, uso único, janela curta e segredo cifrado', async t => {
  const a = await ambiente(t); const segredo = randomBytes(20); const cifrado = totp.cifrar(segredo, Buffer.from(chaveTotp, 'base64'));
  assert.ok(!cifrado.includes(segredo.toString('base64')));
  await a.criar('adm@x.com', 'admin', cifrado); const passo = () => Math.floor(a.relogio.t / 30000);
  const sem = await a.entrar('adm@x.com'); problema(sem, 401); assert.equal(sem.corpo.codigoNecessario, true); assert.equal(sem.cookie, undefined);
  const errada = await a.entrar('adm@x.com', { senha: 'senha-errada-aqui' }); assert.equal(errada.corpo.codigoNecessario, undefined);
  problema(await a.entrar('adm@x.com', { codigo: totp.gerarCodigo(segredo, passo() - 3) }), 401);
  const codigo = totp.gerarCodigo(segredo, passo()); const r = await Promise.all([1, 2].map(() => a.entrar('adm@x.com', { codigo })));
  assert.deepEqual(r.map(x => x.status).sort(), [200, 401]); problema(await a.entrar('adm@x.com', { codigo }), 401);
  a.relogio.t += 30000; assert.equal((await a.entrar('adm@x.com', { codigo: totp.gerarCodigo(segredo, passo()) })).status, 200);
});

test('TOTP segue o vetor oficial da RFC 6238', () => {
  const s = Buffer.from('12345678901234567890');
  assert.equal(totp.gerarCodigo(s, Math.floor(59 / 30)), '287082'); assert.equal(totp.gerarCodigo(s, Math.floor(1111111109 / 30)), '081804');
  assert.equal(totp.verificarCodigo(s, '287082', 59000), 1); for (const c of ['', null, '28708', 'abcdef']) assert.equal(totp.verificarCodigo(s, c, 59000), null);
  const c = totp.cifrar(s, randomBytes(32)); assert.throws(() => totp.decifrar(c, randomBytes(32)));
});

test('exclusão de conta (LGPD): exige senha, apaga dados e sessões; admin não se exclui', async t => {
  const a = await ambiente(t); const id = await a.criar('ana@x.com'); await a.criar('bia@x.com'); await a.criar('adm@x.com', 'admin');
  const { cookie } = await a.entrar('ana@x.com');
  problema(await a.req('/api/conta/excluir', { cookie, corpo: { senha: 'errada' } }), 400);
  problema(await a.req('/api/conta/excluir', { cookie, corpo: { senha: SENHA, id: 'outro' } }), 400);
  assert.equal((await a.req('/api/conta/excluir', { cookie, corpo: { senha: SENHA } })).status, 204);
  problema(await a.req('/api/sessao', { cookie }), 401);
  assert.equal(a.banco.prepare('SELECT count(*) AS n FROM usuarios WHERE id = ?').get(id).n, 0); assert.equal(a.banco.prepare('SELECT count(*) AS n FROM usuarios').get().n, 2);
  assert.ok(!JSON.stringify(a.banco.prepare('SELECT * FROM auditoria').all()).includes('ana@x.com'));
  const adm = await a.entrar('adm@x.com'); problema(await a.req('/api/conta/excluir', { cookie: adm.cookie, corpo: { senha: SENHA } }), 403);
});

test('auditoria é só de acréscimo', async t => {
  const a = await ambiente(t); await a.criar('ana@x.com'); await a.entrar('ana@x.com');
  assert.throws(() => a.banco.exec("UPDATE auditoria SET resultado = 'x'"), /imutavel/); assert.throws(() => a.banco.exec('DELETE FROM auditoria'), /imutavel/);
});

test('entrada hostil: corpo grande, JSON inválido, tipos e SQL injection', async t => {
  const a = await ambiente(t); await a.criar('ana@x.com');
  problema(await a.req('/api/login', { bruto: 'x'.repeat(10300) }), 413); problema(await a.req('/api/login', { bruto: '{' }), 400);
  for (const corpo of [[], { email: 1, senha: 2 }, { email: { $ne: null }, senha: SENHA }, { email: 'ana@x.com', senha: ['a'] }, { email: 'ana@x.com', senha: 'x'.repeat(129) }, { email: 'ana@x.com', senha: SENHA, codigo: 123456 }]) {
    problema(await a.req('/api/login', { corpo }), 400);
  }
  for (const email of ["'or'1'='1@x.com", "ana@x.com'--"]) problema(await a.entrar(email), 401);
  assert.equal(a.banco.prepare('SELECT count(*) AS n FROM usuarios').get().n, 1);
});

test('serviço fora do ar: 503 sem detalhe interno; painel mostra desligado', async t => {
  const a = await ambiente(t); await a.criar('ana@x.com'); const { cookie } = await a.entrar('ana@x.com');
  const r = await a.req('/api/pedidos', { cookie }); problema(r, 503); assert.doesNotMatch(r.texto, /127\.0\.0\.1|ECONN|fetch/);
  const p = await a.req('/api/painel', { cookie }); assert.deepEqual(p.corpo.servicos, { estoque: false, pedidos: false, monitor: false, rabbitmq: false }); assert.equal(p.corpo.pedidos, null);
});

test('erro inesperado vira 500 sem stack e com traceId', async t => {
  const a = await ambiente(t); await a.criar('ana@x.com'); const { cookie } = await a.entrar('ana@x.com');
  a.banco.exec('ALTER TABLE sessoes RENAME TO s2'); const original = console.error; const log = []; console.error = x => log.push(x);
  const r = await a.req('/api/sessao', { cookie }); console.error = original;
  problema(r, 500); assert.doesNotMatch(r.texto, /sessoes|SELECT|\.js|Error/); assert.ok(log.join('').includes(r.corpo.traceId));
});

test('senha: Argon2id com sal, confere e recusa; contas inexistentes nunca passam', async () => {
  const [h1, h2] = [await gerarHash(SENHA), await gerarHash(SENHA)];
  assert.notEqual(h1, h2); assert.equal(await conferir(SENHA, h1), true); assert.equal(await conferir('x', h1), false); assert.equal(await conferir(SENHA, undefined), false);
  assert.deepEqual(await Promise.all(Array.from({ length: 12 }, () => conferir(SENHA, h1))), Array(12).fill(true));
});

test('limites puros: janela renova e atraso soma tentativas simultâneas', () => {
  let agora = 0; const l = criarLimite(2, 1000, () => agora); assert.deepEqual([l('a'), l('a'), l('a'), l('b')], [0, 0, 1, 0]); agora = 1000; assert.equal(l('a'), 0);
  const x = criarAtraso({ agora: () => agora }); for (let i = 0; i < 6; i++) x.contar('a'); assert.equal(x.espera('a'), 1000); assert.equal(x.espera('b'), 0); x.zerar('a'); assert.equal(x.espera('a'), 0);
});

test('produção não migra no boot', () => assert.throws(() => abrirBanco(':memory:', { migrar: false }), /Migration pendente/));

test('front: nenhuma credencial em storage, nenhum HTML dinâmico e nenhum script inline', () => {
  const pasta = path.join(__dirname, '..', 'public');
  for (const f of readdirSync(pasta)) {
    const s = readFileSync(path.join(pasta, f), 'utf8');
    if (f.endsWith('.js')) assert.doesNotMatch(s, /localStorage|sessionStorage|indexedDB|document\.cookie|innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/, f);
    if (f.endsWith('.html')) { assert.doesNotMatch(s, /<script(?![^>]*\bsrc=)|\son\w+=|javascript:|style="/i, f); assert.doesNotMatch(s, /https?:\/\//, f); }
  }
});

const cadastrarEva = a => a.req('/api/cadastro', { corpo: { nome: 'Eva', email: 'eva@x.com', senha: SENHA } });
const situacaoDe = (a, id) => a.banco.prepare('SELECT situacao FROM usuarios WHERE id = ?').get(id).situacao;
async function comAdmin(t) {
  const a = await ambiente(t); const idAdm = await a.criar('adm@x.com', 'admin'); const { cookie } = await a.entrar('adm@x.com');
  const decidir = (id, de, para, c = cookie, extra) => a.req(`/api/usuarios/${id}/situacao`, { cookie: c, corpo: { de, para }, ...extra });
  return { ...a, idAdm, adm: cookie, decidir };
}

test('aprovação: conta nasce pendente e só entra depois de aprovada', async t => {
  const a = await comAdmin(t); const r = await cadastrarEva(a); assert.equal(r.status, 202); assert.match(r.corpo.mensagem, /aprovação/);
  const [u] = (await a.req('/api/usuarios', { cookie: a.adm })).corpo; assert.equal(u.situacao, 'pendente');
  const negado = await a.entrar('eva@x.com'); problema(negado, 403); assert.equal(negado.cookie, undefined); assert.match(negado.corpo.detail, /aguarda/);
  assert.equal(a.banco.prepare('SELECT count(*) AS n FROM sessoes WHERE usuario_id = ?').get(u.id).n, 0);
  assert.equal((await a.decidir(u.id, 'pendente', 'aprovado')).status, 204); assert.equal((await a.entrar('eva@x.com')).status, 200);
});

test('aprovação: recusado não entra e pode ser aprovado depois', async t => {
  const a = await comAdmin(t); await cadastrarEva(a); const [u] = (await a.req('/api/usuarios', { cookie: a.adm })).corpo;
  assert.equal((await a.decidir(u.id, 'pendente', 'recusado')).status, 204);
  const r = await a.entrar('eva@x.com'); problema(r, 403); assert.equal(r.cookie, undefined); assert.match(r.corpo.detail, /não foi liberado/);
  assert.equal((await a.decidir(u.id, 'recusado', 'aprovado')).status, 204); assert.equal((await a.entrar('eva@x.com')).status, 200);
});

test('aprovação: bloqueio derruba a sessão, e reaprovar não a ressuscita', async t => {
  const a = await comAdmin(t); const id = await a.criar('ana@x.com'); const { cookie } = await a.entrar('ana@x.com');
  await a.decidir(id, 'aprovado', 'recusado'); problema(await a.req('/api/sessao', { cookie }), 401);
  await a.decidir(id, 'recusado', 'aprovado'); problema(await a.req('/api/sessao', { cookie }), 401);
});

test('aprovação: a situação é conferida a cada requisição', async t => {
  const a = await ambiente(t); const id = await a.criar('ana@x.com'); const { cookie } = await a.entrar('ana@x.com');
  for (const s of ['pendente', 'recusado']) { a.banco.prepare('UPDATE usuarios SET situacao = ? WHERE id = ?').run(s, id); problema(await a.req('/api/sessao', { cookie }), 401); }
});

test('aprovação: bloqueio durante o login não deixa sessão aberta', async t => {
  const a = await ambiente(t); const id = await a.criar('ana@x.com'); const preparar = a.banco.prepare.bind(a.banco);
  // Bloqueia entre a conferência da conta e a gravação da sessão.
  a.banco.prepare = sql => { if (sql.startsWith('INSERT INTO sessoes')) preparar("UPDATE usuarios SET situacao = 'recusado' WHERE id = ?").run(id); return preparar(sql); };
  const r = await a.entrar('ana@x.com'); problema(r, 401); assert.equal(preparar('SELECT count(*) AS n FROM sessoes').get().n, 0);
});

test('aprovação: senha errada não revela conta pendente, recusada ou inexistente', async t => {
  const a = await ambiente(t); for (const s of ['pendente', 'recusado']) await a.contas.cadastrar({ nome: 'X', email: s + '@x.com', senha: SENHA, situacao: s });
  const limpar = ({ corpo: { traceId, timestamp, ...resto }, status, cookie }) => ({ status, cookie, resto });
  const ref = limpar(await a.entrar('ninguem@x.com')); assert.equal(ref.status, 401);
  for (const s of ['pendente', 'recusado']) assert.deepEqual(limpar(await a.entrar(s + '@x.com', { senha: 'senha-errada-aqui' })), ref);
});

test('aprovação: cliente não lista nem decide, nem sobre a própria conta, e fica auditado', async t => {
  const a = await comAdmin(t); const ana = await a.criar('ana@x.com'); const bia = await a.contas.cadastrar({ nome: 'Bia', email: 'bia@x.com', senha: SENHA });
  const { cookie } = await a.entrar('ana@x.com');
  problema(await a.req('/api/usuarios', { cookie }), 403); problema(await a.decidir(bia, 'pendente', 'aprovado', cookie), 403); problema(await a.decidir(ana, 'aprovado', 'recusado', cookie), 403);
  assert.equal(situacaoDe(a, bia), 'pendente'); assert.equal(situacaoDe(a, ana), 'aprovado');
  assert.equal(a.banco.prepare("SELECT count(*) AS n FROM auditoria WHERE acao = 'acesso_negado' AND usuario_id = ?").get(ana).n, 3);
});

test('aprovação: administrador não aparece na lista nem pode ser bloqueado', async t => {
  const a = await comAdmin(t); const outro = await a.criar('adm2@x.com', 'admin');
  assert.deepEqual((await a.req('/api/usuarios', { cookie: a.adm })).corpo, []);
  for (const id of [outro, a.idAdm]) { problema(await a.decidir(id, 'aprovado', 'recusado'), 404); assert.equal(situacaoDe(a, id), 'aprovado'); }
});

test('aprovação: tela antiga não desfaz a decisão de outro administrador', async t => {
  const a = await comAdmin(t); const id = await a.contas.cadastrar({ nome: 'Bia', email: 'bia@x.com', senha: SENHA });
  await a.decidir(id, 'pendente', 'recusado'); problema(await a.decidir(id, 'pendente', 'aprovado'), 409); assert.equal(situacaoDe(a, id), 'recusado');
});

test('aprovação: entrada inválida, outra origem e ID falso não mudam nada', async t => {
  const a = await comAdmin(t); const id = await a.contas.cadastrar({ nome: 'Bia', email: 'bia@x.com', senha: SENHA });
  for (const para of ['admin', 'pendente', '', null, ['aprovado'], undefined]) problema(await a.decidir(id, 'pendente', para), 400);
  problema(await a.req(`/api/usuarios/${id}/situacao`, { cookie: a.adm, corpo: { de: 'pendente', para: 'aprovado', papel: 'admin' } }), 400);
  problema(await a.decidir(id, 'pendente', 'aprovado', a.adm, { origem: 'http://mau.com' }), 403);
  for (const x of ['x', '1', '00000000-0000-4000-8000-000000000000', "'%20OR%201=1"]) problema(await a.decidir(x, 'pendente', 'aprovado'), 404);
  assert.equal(situacaoDe(a, id), 'pendente');
});

test('aprovação: lista só os campos do contrato, pendentes primeiro e com teto', async t => {
  const a = await comAdmin(t); await a.criar('ana@x.com'); await a.contas.cadastrar({ nome: 'Bia', email: 'bia@x.com', senha: SENHA }); a.relogio.t += 1000; await a.criar('caio@x.com');
  const r = (await a.req('/api/usuarios', { cookie: a.adm })).corpo;
  assert.deepEqual(r.map(u => u.email), ['bia@x.com', 'caio@x.com', 'ana@x.com']); assert.deepEqual(Object.keys(r[0]).sort(), ['criadoEm', 'email', 'id', 'nome', 'situacao']);
  assert.equal((await a.req('/api/usuarios?limit=1&page=2', { cookie: a.adm })).corpo[0].email, 'caio@x.com'); problema(await a.req('/api/usuarios?limit=101', { cookie: a.adm }), 400);
});

test('aprovação: auditoria diz quem decidiu o quê, sem nome nem e-mail', async t => {
  const a = await comAdmin(t); const id = await a.contas.cadastrar({ nome: 'Bia', email: 'bia@x.com', senha: SENHA }); await a.decidir(id, 'pendente', 'aprovado');
  const l = a.banco.prepare("SELECT * FROM auditoria WHERE acao = 'conta_situacao'").all(); assert.equal(l.length, 1);
  assert.deepEqual([l[0].usuario_id, l[0].alvo, l[0].detalhe, l[0].resultado], [a.idAdm, id, 'pendente->aprovado', 'ok']); assert.doesNotMatch(JSON.stringify(l), /bia@x/i);
});

test('aprovação: sem auditoria a decisão é desfeita', async t => {
  const a = await comAdmin(t); const id = await a.contas.cadastrar({ nome: 'Bia', email: 'bia@x.com', senha: SENHA });
  a.banco.exec("CREATE TRIGGER falha BEFORE INSERT ON auditoria WHEN NEW.acao = 'conta_situacao' BEGIN SELECT RAISE(ABORT, 'falha'); END");
  const original = console.error; console.error = () => {}; const r = await a.decidir(id, 'pendente', 'aprovado'); console.error = original;
  problema(r, 500); assert.equal(situacaoDe(a, id), 'pendente');
});

test('migration 2: contas que já existiam continuam aprovadas e as novas nascem pendentes', async t => {
  const { mkdtempSync, rmSync } = require('node:fs'); const { DatabaseSync } = require('node:sqlite');
  const pasta = mkdtempSync(path.join(require('node:os').tmpdir(), 'mig-')); t.after(() => rmSync(pasta, { recursive: true, force: true }));
  const arquivo = path.join(pasta, 'b.sqlite'); let b = new DatabaseSync(arquivo);
  // Retrato do esquema da versão 1, independente do código atual.
  b.exec("CREATE TABLE usuarios (id TEXT PRIMARY KEY, nome TEXT NOT NULL, email TEXT NOT NULL UNIQUE, senha_hash TEXT NOT NULL, papel TEXT NOT NULL CHECK (papel IN ('cliente', 'admin')), totp TEXT, totp_passo INTEGER NOT NULL DEFAULT 0, criado_em TEXT NOT NULL); PRAGMA user_version = 1");
  for (const p of ['cliente', 'admin']) b.prepare("INSERT INTO usuarios (id, nome, email, senha_hash, papel, criado_em) VALUES (?, 'x', ?, 'h', ?, 'd')").run(p, p, p);
  b.close(); b = abrirBanco(arquivo, { migrar: true }); b.close(); b = abrirBanco(arquivo, { migrar: false });
  assert.deepEqual(b.prepare('SELECT situacao FROM usuarios').all().map(u => u.situacao), ['aprovado', 'aprovado']);
  b.exec("INSERT INTO usuarios (id, nome, email, senha_hash, papel, criado_em) VALUES ('n', 'x', 'n', 'h', 'cliente', 'd')");
  assert.equal(b.prepare("SELECT situacao FROM usuarios WHERE id = 'n'").get().situacao, 'pendente');
  assert.throws(() => b.exec("UPDATE usuarios SET situacao = 'outra'"), /CHECK/); b.close();
});
