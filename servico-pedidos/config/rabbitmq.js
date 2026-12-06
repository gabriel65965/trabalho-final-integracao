const amqp = require('amqplib');

const exchange = 'pedidos.eventos';

async function conectar() {
  const url = new URL(process.env.RABBITMQ_URL || 'amqp://estoque:estoque_local@localhost:5672');
  if (!url.searchParams.has('heartbeat')) url.searchParams.set('heartbeat', '5');
  const conexao = await amqp.connect(url.toString(), { timeout: 5000 });
  // A reconexão é feita pelo laço do publicador.
  conexao.on('error', () => {});
  try {
    const canal = await conexao.createConfirmChannel();
    canal.on('error', () => {});
    await canal.assertExchange(exchange, 'topic', { durable: true });
    // A fila existe antes do monitor iniciar, para reter os primeiros eventos.
    await canal.assertQueue('fila.monitor', {
      durable: true, deadLetterExchange: 'monitor.erros', deadLetterRoutingKey: 'invalido'
    });
    await canal.bindQueue('fila.monitor', exchange, 'pedido.*');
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
      canal.publish(exchange, evento.tipo, Buffer.from(JSON.stringify(evento)), {
        persistent: true, contentType: 'application/json', messageId: evento.eventoId
      }, confirmar);
    } catch (error) {
      confirmar(error);
    }
  });
}

module.exports = { conectar, publicar, exchange };
