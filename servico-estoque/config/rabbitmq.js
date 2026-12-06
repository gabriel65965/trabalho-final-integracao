const amqp = require('amqplib');
require('dotenv').config({ path: require('node:path').join(__dirname, '..', '.env'), quiet: true });

const exchange = 'estoque.eventos';
const filas = ['fila.auditoria', 'fila.compras', 'fila.vitrine'];

async function conectar() {
  const url = new URL(process.env.RABBITMQ_URL || 'amqp://estoque:estoque_local@localhost:5672');
  if (!url.searchParams.has('heartbeat')) url.searchParams.set('heartbeat', '5');
  const conexao = await amqp.connect(url.toString(), { timeout: 5000 });
  // A reconexão é feita pelos laços do publicador e dos consumidores.
  conexao.on('error', () => {});
  try {
    const canal = await conexao.createConfirmChannel();
    canal.on('error', () => {});
    await canal.assertExchange(exchange, 'fanout', { durable: true });
    await canal.assertExchange('estoque.erros', 'direct', { durable: true });
    await canal.assertQueue('fila.erros', { durable: true });
    await canal.bindQueue('fila.erros', 'estoque.erros', 'invalido');
    // Criar as filas aqui retém mensagens mesmo antes do primeiro worker iniciar.
    for (const fila of filas) {
      await canal.assertQueue(fila, {
        durable: true,
        deadLetterExchange: 'estoque.erros',
        deadLetterRoutingKey: 'invalido'
      });
      await canal.bindQueue(fila, exchange, '');
    }
    // Cada serviço publicador garante a fila do monitor e liga a própria exchange.
    await canal.assertQueue('fila.monitor', {
      durable: true, deadLetterExchange: 'monitor.erros', deadLetterRoutingKey: 'invalido'
    });
    await canal.bindQueue('fila.monitor', exchange, '');
    return { conexao, canal };
  } catch (error) {
    await conexao.close().catch(() => {});
    throw error;
  }
}

async function publicar(canal, evento) {
  await new Promise((resolve, reject) => {
    const limite = setTimeout(() => reject(new Error('RabbitMQ não confirmou a publicação.')), 10000);
    const confirmar = error => {
      clearTimeout(limite);
      if (error) reject(error);
      else resolve();
    };
    try {
      canal.publish(exchange, '', Buffer.from(JSON.stringify(evento)), {
        persistent: true,
        contentType: 'application/json',
        messageId: evento.eventoId
      }, confirmar);
    } catch (error) {
      confirmar(error);
    }
  });
}

module.exports = { conectar, publicar, exchange, filas };
