const { setTimeout: esperar } = require('node:timers/promises');
const { sanitizar } = require('../config/seguranca');
const supabase = require('../config/database');
const { conectar, publicar } = require('../config/rabbitmq');

function iniciarPublicador() {
  let encerrando = false;
  let conexao;
  const cancelar = new AbortController();

  async function executar() {
    while (!encerrando) {
      try {
        const rabbit = await conectar();
        conexao = rabbit.conexao;
        let conectado = true;
        conexao.once('close', () => { conectado = false; });
        rabbit.canal.once('close', () => { conectado = false; });
        console.log(JSON.stringify({ servico: 'publicador', estado: 'conectado' }));

        while (!encerrando && conectado) {
          const { data, error } = await supabase.from('eventos_estoque_outbox')
            .select('id,payload').is('publicado_em', null).order('id').limit(50);
          if (error) throw error;

          for (const evento of data) {
            if (encerrando) break;
            await publicar(rabbit.canal, evento.payload);
            const resultado = await supabase.from('eventos_estoque_outbox')
              .update({ publicado_em: new Date().toISOString() }).eq('id', evento.id);
            if (resultado.error) throw resultado.error;
          }
          await esperar(1000, null, { signal: cancelar.signal });
        }
      } catch (error) {
        if (!encerrando) {
          console.error(JSON.stringify({ servico: 'publicador', estado: 'aguardando_reconexao', erro: sanitizar(error) }));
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

module.exports = { iniciarPublicador };
