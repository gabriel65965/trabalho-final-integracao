const { setTimeout: esperar } = require('node:timers/promises');
const amqp = require('amqplib');
const { validar } = require('./banco');
const { sanitizar } = require('../config/seguranca');

const fila = 'fila.monitor';

async function conectar() {
  const url = new URL(process.env.RABBITMQ_URL || 'amqp://estoque:estoque_local@localhost:5672');
  if (!url.searchParams.has('heartbeat')) url.searchParams.set('heartbeat', '5');
  const conexao = await amqp.connect(url.toString(), { timeout: 5000 });
  conexao.on('error', () => {});
  try {
    const canal = await conexao.createChannel();
    canal.on('error', () => {});
    await canal.assertExchange('pedidos.eventos', 'topic', { durable: true });
    await canal.assertExchange('estoque.eventos', 'fanout', { durable: true });
    await canal.assertExchange('monitor.erros', 'direct', { durable: true });
    await canal.assertQueue('fila.monitor.erros', { durable: true });
    await canal.bindQueue('fila.monitor.erros', 'monitor.erros', 'invalido');
    await canal.assertQueue(fila, { durable: true, deadLetterExchange: 'monitor.erros', deadLetterRoutingKey: 'invalido' });
    await canal.bindQueue(fila, 'pedidos.eventos', 'pedido.*');
    await canal.bindQueue(fila, 'estoque.eventos', '');
    return { conexao, canal };
  } catch (error) {
    await conexao.close().catch(() => {});
    throw error;
  }
}

async function tratar(canal, mensagem, monitor) {
  const origem = mensagem.fields.exchange;
  let evento;
  try {
    evento = JSON.parse(mensagem.content.toString());
    validar(origem, evento);
  } catch (error) {
    console.error(JSON.stringify({ servico: 'monitor', estado: 'contrato_invalido', erro: sanitizar(error) }));
    canal.nack(mensagem, false, false);
    return;
  }
  let id;
  try {
    id = monitor.registrar(origem, evento);
  } catch (error) {
    console.error(JSON.stringify({ servico: 'monitor', estado: 'nova_tentativa', erro: sanitizar(error) }));
    await esperar(1000);
    canal.nack(mensagem, false, true);
    return;
  }
  canal.ack(mensagem);
  // Log interno do servidor, fora do alcance de usuários.
  const p = monitor.buscar(id, { papel: 'admin' });
  if (p) console.log(JSON.stringify({ servico: 'monitor', evento: evento.tipo, pedidoId: id, situacao: p.situacao, detalhe: p.detalhe }));
}

function iniciarConsumidor(monitor) {
  let encerrando = false;
  let conexao;
  const cancelar = new AbortController();
  const estado = { conectado: false };

  async function executar() {
    while (!encerrando) {
      try {
        const rabbit = await conectar();
        conexao = rabbit.conexao;
        const fechado = new Promise(resolve => {
          conexao.once('close', resolve);
          rabbit.canal.once('close', resolve);
        });
        await rabbit.canal.prefetch(1);
        await rabbit.canal.consume(fila, mensagem => {
          if (!mensagem) return;
          // Se a conexão caiu, o broker reentrega a mensagem ao reconectar.
          tratar(rabbit.canal, mensagem, monitor).catch(() => {});
        }, { noAck: false });
        estado.conectado = true;
        console.log(JSON.stringify({ servico: 'monitor', estado: 'escutando' }));
        await fechado;
      } catch (error) {
        if (!encerrando) console.error(JSON.stringify({ servico: 'monitor', estado: 'aguardando_reconexao', erro: sanitizar(error) }));
      } finally {
        estado.conectado = false;
        await conexao?.close().catch(() => {});
        conexao = undefined;
      }
      if (!encerrando) await esperar(3000, null, { signal: cancelar.signal }).catch(() => {});
    }
  }

  const tarefa = executar();
  return {
    estado,
    async parar() {
      encerrando = true;
      cancelar.abort();
      await conexao?.close().catch(() => {});
      await tarefa;
    }
  };
}

module.exports = { iniciarConsumidor, tratar };
