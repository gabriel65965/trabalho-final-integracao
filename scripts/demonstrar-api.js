const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { criarAmbiente } = require('./apoio-demo');

(async () => {
  const a = await criarAmbiente({ eventos: false }); let falha;
  try {
    for (const s of ['estoque', 'pedidos', 'gateway']) await a.ligar(s);
    const anonimo = await a.req('/api/pedidos'); assert.equal(anonimo.status, 401);
    a.registrar('Anônimo é recusado', { status: 401 });
    const adm = await a.conta('admin', true); const ana = await a.conta('ana'); const bia = await a.conta('bia');
    const negado = await a.req('/api/produtos', { cookie: ana, corpo: { nome: 'X', precoCentavos: 1, saldo: 1 } }); assert.equal(negado.status, 403);
    a.registrar('Cliente não cadastra produto', { status: 403 });
    const cad = await a.req('/api/produtos', { cookie: adm, corpo: { nome: `Trabalho final API ${a.relatorio.data}`, precoCentavos: 1250, saldo: 5 } });
    assert.equal(cad.status, 201, JSON.stringify(cad.dados)); const p = cad.dados.id;
    a.registrar('RF01 cadastro de produto', { status: 201, produto: p, saldo: 5 });
    const lista = await a.req('/api/produtos', { cookie: ana }); assert.ok(lista.dados.some(x => x.id === p));
    a.registrar('RF02 consulta de produtos', { status: 200, produto_encontrado: true });
    const saldo = async () => (await a.req('/api/produtos/' + p, { cookie: ana })).dados.saldo;
    assert.equal(await saldo(), 5); a.registrar('RF03 consulta individual de estoque', { status: 200, saldo: 5 });
    const comprar = (cookie, quantidade, chave = randomUUID()) => a.req('/api/pedidos', { cookie, chave, corpo: { produtoId: p, quantidade } });
    const chave = randomUUID(); const ok = await comprar(ana, 2, chave);
    assert.equal(ok.status, 201, JSON.stringify(ok.dados)); assert.equal(ok.dados.totalCentavos, 2500); assert.equal(await saldo(), 3);
    a.registrar('RF04 e RF05 pedido confirmado com baixa automática', { status: 201, pedido: ok.dados.id, total_centavos: 2500, saldo: 3 });
    assert.equal((await comprar(ana, 2, chave)).status, 200); assert.equal(await saldo(), 3);
    a.registrar('Repetição sem baixa duplicada', { status: 200, saldo: 3 });
    const alheio = await a.req('/api/pedidos/' + ok.dados.id, { cookie: bia }); const nada = await a.req('/api/pedidos/' + randomUUID(), { cookie: bia });
    assert.equal(alheio.status, 404); assert.equal(alheio.dados.detail, nada.dados.detail);
    a.registrar('BOLA/IDOR: pedido alheio responde igual a inexistente', { status: 404 });
    assert.deepEqual((await a.req('/api/pedidos', { cookie: bia })).dados, []); a.registrar('BOLA/IDOR: listagem não mostra pedidos alheios', { pedidos: 0 });
    assert.equal((await a.req('/api/pedidos/' + ok.dados.id, { cookie: adm })).status, 200); a.registrar('Admin consulta pedido de cliente', { status: 200 });
    const csrf = await a.req('/api/pedidos', { cookie: ana, origem: 'http://site-malicioso.example', chave: randomUUID(), corpo: { produtoId: p, quantidade: 1 } });
    assert.equal(csrf.status, 403); assert.equal(await saldo(), 3); a.registrar('CSRF: outra origem é recusada', { status: 403, saldo: 3 });
    const recusa = await comprar(ana, 4); assert.equal(recusa.status, 409); assert.equal(recusa.dados.pedido.status, 'RECUSADO');
    a.registrar('Recusa por estoque insuficiente', { status: 409 });
    assert.equal((await comprar(ana, 0)).status, 400); a.registrar('Validação de quantidade', { status: 400 });
    const conc = await Promise.all([ana, bia].map(c => comprar(c, 2))); assert.deepEqual(conc.map(r => r.status).sort(), [201, 409]); assert.equal(await saldo(), 1);
    a.registrar('Pedidos concorrentes preservam saldo', { respostas: [201, 409], saldo: 1 });
    await a.desligar('pedidos'); await a.ligar('pedidos');
    assert.equal((await a.req('/api/pedidos/' + ok.dados.id, { cookie: ana })).dados.status, 'CONFIRMADO'); a.registrar('Persistência após reinício de Pedidos', { status: 200 });
    await a.desligar('estoque'); assert.equal((await comprar(ana, 1)).status, 503); a.registrar('Estoque desligado não confirma pedido', { status: 503 });
    await a.req('/api/logout', { cookie: ana, corpo: {} }); assert.equal((await a.req('/api/pedidos', { cookie: ana })).status, 401);
    a.registrar('Logout invalida a sessão no servidor', { status: 401 });
  } catch (erro) { falha = erro; } finally { await a.concluir('testes-integracao-api.json', falha); }
})();
