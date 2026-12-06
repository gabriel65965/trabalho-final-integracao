const { setTimeout: esperar } = require('node:timers/promises');
const { sanitizar } = require('../config/seguranca');
const { conectar } = require('../config/rabbitmq');

function validarEvento(evento) {
  const inteiros = ['produtoId', 'quantidadeMovimentada', 'saldoAnterior', 'saldoAtual', 'estoqueMinimo'];
  if (!evento || typeof evento !== 'object' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(evento.eventoId) ||
      typeof evento.nomeProduto !== 'string' || !evento.nomeProduto.trim() ||
      !['ENTRADA', 'SAIDA'].includes(evento.tipo) ||
      !inteiros.every(campo => Number.isSafeInteger(evento[campo]) && evento[campo] >= 0) ||
      evento.produtoId === 0 || evento.quantidadeMovimentada === 0 ||
      typeof evento.timestamp !== 'string' || !Number.isFinite(Date.parse(evento.timestamp))) {
    throw new Error('Contrato de evento inválido.');
  }
  const esperado = evento.saldoAnterior + (evento.tipo === 'ENTRADA' ? 1 : -1) * evento.quantidadeMovimentada;
  if (esperado !== evento.saldoAtual) throw new Error('Saldos do evento são inconsistentes.');
}

async function iniciarConsumidor(fila, processar) {
  let encerrando = false;
  let conexao;
  const cancelar = new AbortController();
  const encerrar = () => {
    encerrando = true;
    cancelar.abort();
    conexao?.close().catch(() => {});
  };
  process.once('SIGINT', encerrar);
  process.once('SIGTERM', encerrar);

  while (!encerrando) {
    try {
      const rabbit = await conectar();
      conexao = rabbit.conexao;
      const canal = rabbit.canal;
      const fechado = new Promise(resolve => {
        conexao.once('close', resolve);
        canal.once('close', resolve);
      });
      await canal.prefetch(1);
      await canal.consume(fila, async mensagem => {
        if (!mensagem) return;
        let evento;
        try {
          evento = JSON.parse(mensagem.content.toString());
          validarEvento(evento);
        } catch (error) {
          console.error(JSON.stringify({ fila, estado: 'contrato_invalido', erro: sanitizar(error) }));
          try { canal.nack(mensagem, false, false); } catch { /* Conexão encerrada. */ }
          return;
        }

        try {
          await processar(evento);
          canal.ack(mensagem);
          console.log(JSON.stringify({ fila, estado: 'confirmado', eventoId: evento.eventoId }));
        } catch (error) {
          console.error(JSON.stringify({ fila, estado: 'nova_tentativa', eventoId: evento.eventoId, erro: sanitizar(error) }));
          await esperar(1000);
          try { canal.nack(mensagem, false, true); } catch { /* O broker reentrega ao reconectar. */ }
        }
      }, { noAck: false });
      console.log(JSON.stringify({ fila, estado: 'escutando' }));
      await fechado;
    } catch (error) {
      if (!encerrando) console.error(JSON.stringify({ fila, estado: 'aguardando_reconexao', erro: sanitizar(error) }));
    } finally {
      await conexao?.close().catch(() => {});
      conexao = undefined;
    }
    if (!encerrando) await esperar(3000, null, { signal: cancelar.signal }).catch(() => {});
  }
}

module.exports = { iniciarConsumidor, validarEvento };
