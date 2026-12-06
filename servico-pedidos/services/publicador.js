const { setTimeout: esperar } = require('node:timers/promises');
const rabbit = require('../config/rabbitmq');
const { sanitizar } = require('../config/seguranca');
const { pendentes, marcarPublicado } = require('./outbox');

async function publicarPendentes(banco, canal, publicar) {
  for (const { id, evento } of pendentes(banco)) {
    // Só marca depois da confirmação do broker. Se cair aqui, o evento é reenviado.
    await publicar(canal, evento);
    marcarPublicado(banco, id);
  }
}

function iniciarPublicador(banco) {
  let encerrando = false;
  let conexao;
  const cancelar = new AbortController();

  async function executar() {
    while (!encerrando) {
      try {
        const aberto = await rabbit.conectar();
        conexao = aberto.conexao;
        let conectado = true;
        conexao.once('close', () => { conectado = false; });
        aberto.canal.once('close', () => { conectado = false; });
        console.log(JSON.stringify({ servico: 'pedidos-publicador', estado: 'conectado' }));
        while (!encerrando && conectado) {
          await publicarPendentes(banco, aberto.canal, rabbit.publicar);
          await esperar(500, null, { signal: cancelar.signal });
        }
      } catch (error) {
        if (!encerrando) {
          console.error(JSON.stringify({ servico: 'pedidos-publicador', estado: 'aguardando_reconexao', erro: sanitizar(error) }));
        }
      } finally {
        await conexao?.close().catch(() => {});
        conexao = undefined;
      }
      if (!encerrando) await esperar(3000, null, { signal: cancelar.signal }).catch(() => {});
    }
  }

  const tarefa = executar();
  return async () => {
    encerrando = true;
    cancelar.abort();
    await conexao?.close().catch(() => {});
    await tarefa;
  };
}

module.exports = { iniciarPublicador, publicarPendentes };
