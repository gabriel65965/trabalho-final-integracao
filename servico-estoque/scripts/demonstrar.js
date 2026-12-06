const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: esperar } = require('node:timers/promises');
const { createInterface } = require('node:readline/promises');
const path = require('node:path');
const { generateKeyPairSync, randomUUID } = require('node:crypto');
const { emitirToken } = require('../config/seguranca');
// Chaves só desta execução: o script age como o gateway, com papel de admin.
const chave = generateKeyPairSync('ed25519');
const publica = chave.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
process.env.CHAVE_PUBLICA_GATEWAY = process.env.CHAVE_PUBLICA_PEDIDOS = publica;
const operador = randomUUID();
const supabase = require('../config/database');
const { conectar, publicar } = require('../config/rabbitmq');

const raiz = path.resolve(__dirname, '..');
const automatico = process.argv.includes('--automatico');
const filhos = [];
const cancelar = new AbortController();
const base = `http://127.0.0.1:${process.env.PORTA || 3000}`;
process.once('SIGINT', () => cancelar.abort());

function iniciar(arquivo) {
  const filho = spawn(process.execPath, [arquivo], { cwd: raiz, env: process.env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  filho.on('error', error => console.error(error.message));
  filho.stdout.on('data', dados => process.stdout.write(dados));
  filho.stderr.on('data', dados => process.stderr.write(dados));
  filhos.push(filho);
  return filho;
}

async function parar(filho) {
  if (filho.exitCode !== null || filho.signalCode !== null) return;
  const encerrado = once(filho, 'exit');
  filho.kill();
  await encerrado;
}

async function aguardar(descricao, verificar) {
  const limite = Date.now() + 45000;
  while (Date.now() < limite) {
    if (cancelar.signal.aborted) throw new Error('Demonstração interrompida.');
    if (await verificar()) return;
    await esperar(500);
  }
  throw new Error(`Tempo esgotado ao aguardar ${descricao}.`);
}

async function post(caminho, corpo) {
  const inicio = performance.now();
  const resposta = await fetch(base + caminho, {
    method: 'POST', headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${emitirToken(chave.privateKey, { iss: 'gateway', aud: 'estoque', sub: operador, papel: 'admin' })}`
    }, body: JSON.stringify(corpo),
    signal: AbortSignal.timeout(15000)
  });
  const dados = await resposta.json();
  console.log(JSON.stringify({ metodo: 'POST', caminho, status: resposta.status, duracaoMs: Math.round(performance.now() - inicio) }));
  return { status: resposta.status, dados };
}

async function registros(tabela, eventos) {
  const { data, error } = await supabase.from(tabela).select('*').in('evento_id', eventos);
  if (error) throw error;
  return data;
}

async function produtoAtual(id) {
  const { data, error } = await supabase.from('produtos').select('estoque,disponivel').eq('id', id).single();
  if (error) throw error;
  return data;
}

async function pausar(texto) {
  if (automatico) return;
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try { await terminal.question(`\n${texto}\nPressione Enter para continuar.\n`, { signal: cancelar.signal }); }
  finally { terminal.close(); }
}

(async () => {
  let rabbit;
  try {
    rabbit = await conectar();
    for (const fila of ['fila.auditoria', 'fila.compras', 'fila.vitrine']) {
      const estado = await rabbit.canal.checkQueue(fila);
      assert.equal(estado.consumerCount, 0, `Encerre os workers já abertos antes da demonstração (${fila}).`);
      assert.equal(estado.messageCount, 0, `Processe as mensagens anteriores antes da demonstração (${fila}).`);
    }
    const servidorExistente = await fetch(base, { signal: AbortSignal.timeout(2000) }).then(() => true).catch(() => false);
    assert.equal(servidorExistente, false, `Encerre a API da porta ${process.env.PORTA || 3000} antes de executar a demonstração.`);

    iniciar('index.js');
    await aguardar('a API iniciar', () => fetch(base + '/healthz').then(resposta => resposta.ok).catch(() => false));
    const cadastro = await post('/produtos', { nome: `Demonstração RabbitMQ ${new Date().toISOString()}`, preco_centavos: 12000, estoque: 6, estoque_minimo: 5 });
    assert.equal(cadastro.status, 201, JSON.stringify(cadastro.dados));
    const produtoId = cadastro.dados.id;
    iniciar('workers/auditoria.js');
    iniciar('workers/vitrine.js');
    let compras = iniciar('workers/compras.js');
    await aguardar('o worker de compras conectar', async () => (await rabbit.canal.checkQueue('fila.compras')).consumerCount === 1);
    await parar(compras);
    await aguardar('o worker de compras desconectar', async () => (await rabbit.canal.checkQueue('fila.compras')).consumerCount === 0);
    console.log('\nWORKER DE COMPRAS PARADO');

    const venda1 = await post(`/produtos/${produtoId}/movimentar`, { tipo: 'SAIDA', quantidade: 2 });
    const venda2 = await post(`/produtos/${produtoId}/movimentar`, { tipo: 'SAIDA', quantidade: 1 });
    assert.equal(venda1.status, 200);
    assert.equal(venda2.status, 200);
    const eventos = [venda1.dados.evento.eventoId, venda2.dados.evento.eventoId];
    await aguardar('duas mensagens retidas', async () => (await rabbit.canal.checkQueue('fila.compras')).messageCount === 2);
    assert.equal((await registros('alertas_reposicao', eventos)).length, 0);
    console.log(JSON.stringify({ verificacao: 'worker_parado', vendasHTTP: [200, 200], filaComprasReady: 2, alertasGravados: 0, produtoId }));
    await pausar('Abra http://localhost:15672 e mostre fila.compras com 2 mensagens Ready e nenhum consumidor.');

    compras = iniciar('workers/compras.js');
    await aguardar('os dois alertas no Supabase', async () => (await registros('alertas_reposicao', eventos)).length === 2);
    await aguardar('a fila de compras esvaziar', async () => (await rabbit.canal.checkQueue('fila.compras')).messageCount === 0);
    console.log(JSON.stringify({ verificacao: 'worker_reiniciado', filaComprasReady: 0, alertasGravados: 2, produtoId }));
    await pausar('Mostre a fila de compras vazia e os dois alertas na tabela alertas_reposicao do Supabase.');

    const zerar = await post(`/produtos/${produtoId}/movimentar`, { tipo: 'SAIDA', quantidade: 3 });
    assert.equal(zerar.status, 200);
    await aguardar('a vitrine ficar indisponível', async () => (await produtoAtual(produtoId)).disponivel === false);
    const repor = await post(`/produtos/${produtoId}/movimentar`, { tipo: 'ENTRADA', quantidade: 10 });
    assert.equal(repor.status, 200);
    await aguardar('a vitrine voltar a ficar disponível', async () => (await produtoAtual(produtoId)).disponivel === true);
    await aguardar('a auditoria das duas vendas', async () => (await registros('movimentacoes_estoque', eventos)).length === 2);
    await publicar(rabbit.canal, venda1.dados.evento);
    await aguardar('todos os consumidores confirmarem', async () => {
      for (const fila of ['fila.auditoria', 'fila.compras', 'fila.vitrine']) {
        const estado = await rabbit.canal.checkQueue(fila);
        if (estado.messageCount > 0) return false;
      }
      return true;
    });
    // Dar tempo ao consumidor que recebeu a duplicata e ainda está gravando.
    await esperar(2000);
    assert.equal((await registros('movimentacoes_estoque', eventos)).length, 2);
    assert.equal((await registros('alertas_reposicao', eventos)).length, 2);
    const insuficiente = await post(`/produtos/${produtoId}/movimentar`, { tipo: 'SAIDA', quantidade: 99999 });
    assert.equal(insuficiente.status, 409);
    console.log(JSON.stringify({ resultado: 'APROVADO', produtoId, auditoriaSemDuplicatas: true, comprasSemDuplicatas: true, vitrineZero: false, vitrineReposicao: true, saldoFinal: (await produtoAtual(produtoId)).estoque }));
  } finally {
    await Promise.all(filhos.map(parar));
    await rabbit?.conexao.close().catch(() => {});
  }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
