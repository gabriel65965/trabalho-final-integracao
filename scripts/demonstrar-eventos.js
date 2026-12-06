const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { existsSync, readFileSync } = require('node:fs');
const { parseEnv } = require('node:util');
const { criarAmbiente, raiz } = require('./apoio-demo');
const { conectar } = require('../servico-pedidos/config/rabbitmq');

(async () => {
  const a = await criarAmbiente({ eventos: true }); let falha; let rabbit;
  // O script inspeciona a fila no mesmo broker de Pedidos. Cada serviço lê o próprio .env.
  const env = path.join(raiz, 'servico-pedidos', '.env');
  if (!process.env.RABBITMQ_URL && existsSync(env)) process.env.RABBITMQ_URL = parseEnv(readFileSync(env, 'utf8')).RABBITMQ_URL || '';
  try {
    rabbit = await conectar();
    const fila = () => rabbit.canal.checkQueue('fila.monitor');
    const inicial = await fila();
    assert.equal(inicial.consumerCount, 0, 'Encerre o npm run trabalho antes da demonstração.');
    assert.equal(inicial.messageCount, 0, 'Há mensagens anteriores: rode npm run trabalho até a fila.monitor esvaziar e encerre-o.');
    for (const s of ['estoque', 'pedidos', 'monitor', 'gateway']) await a.ligar(s);
    const adm = await a.conta('admin', true); const ana = await a.conta('ana'); const bia = await a.conta('bia');
    const cad = await a.req('/api/produtos', { cookie: adm, corpo: { nome: `Demonstração de eventos ${a.relatorio.data}`, precoCentavos: 1250, saldo: 10 } });
    assert.equal(cad.status, 201, JSON.stringify(cad.dados)); const produtoId = cad.dados.id;
    const comprar = (quantidade, chave = randomUUID()) => a.req('/api/pedidos', { cookie: ana, chave, corpo: { produtoId, quantidade } });
    const situacao = (id, esperada) => a.aguardar(`a situação ${esperada}`, async () => (await a.req('/api/monitor/' + id, { cookie: ana })).dados.situacao === esperada);

    const ok = await comprar(2); assert.equal(ok.status, 201, JSON.stringify(ok.dados)); await situacao(ok.dados.id, 'OK');
    a.registrar('Pedido e baixa conferidos pelo monitor', { pedido: ok.dados.id, situacao: 'OK' });
    assert.equal((await a.req('/api/monitor/' + ok.dados.id, { cookie: bia })).status, 404); a.registrar('BOLA/IDOR: monitor não mostra pedido alheio', { status: 404 });
    const rec = await comprar(99); assert.equal(rec.status, 409); await situacao(rec.dados.pedido.id, 'RECUSADO');
    a.registrar('Recusa notificada ao monitor', { situacao: 'RECUSADO' });

    await a.desligar('estoque');
    // O gateway precisa do Estoque para achar o produto: sem ele, nada é gravado e a chave pode ser reusada.
    const chave = randomUUID(); assert.equal((await comprar(1, chave)).status, 503); a.registrar('Estoque desligado: pedido não é aceito', { status: 503 });
    await a.ligar('estoque'); const volta = await comprar(1, chave); assert.equal(volta.status, 201); await situacao(volta.dados.id, 'OK');
    a.registrar('Estoque religado: mesma chave conclui o pedido', { situacao: 'OK' });

    await a.desligar('monitor');
    await a.aguardar('o monitor desconectar', async () => (await fila()).consumerCount === 0);
    const retido = await comprar(1); assert.equal(retido.status, 201);
    // pedido.criado, pedido.confirmado e a movimentação do Estoque.
    await a.aguardar('três mensagens retidas', async () => (await fila()).messageCount === 3);
    a.registrar('Monitor desligado: a compra funciona e a fila retém os eventos', { fila_monitor: 3 });
    await a.ligar('monitor'); await situacao(retido.dados.id, 'OK');
    a.registrar('Monitor religado: nenhum evento perdido', { situacao: 'OK' });
    const { resumo } = (await a.req('/api/painel', { cookie: ana })).dados;
    assert.deepEqual(resumo, { OK: 3, RECUSADO: 1, PENDENTE: 0, AGUARDANDO: 0, DIVERGENTE: 0 }); a.registrar('Resumo do monitor', resumo);
  } catch (erro) { falha = erro; } finally {
    await rabbit?.conexao.close().catch(() => {});
    await a.concluir('testes-integracao-eventos.json', falha);
  }
})();
