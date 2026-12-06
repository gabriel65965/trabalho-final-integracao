const supabase = require('../config/database');
const { iniciarConsumidor } = require('../services/consumidor');

async function processar(evento) {
  const { error } = await supabase.from('movimentacoes_estoque').upsert({
    evento_id: evento.eventoId,
    produto_id: evento.produtoId,
    tipo: evento.tipo,
    quantidade: evento.quantidadeMovimentada,
    saldo_anterior: evento.saldoAnterior,
    saldo_atual: evento.saldoAtual,
    criado_em: evento.timestamp
  }, { onConflict: 'evento_id', ignoreDuplicates: true });
  if (error) throw error;
}

if (require.main === module) iniciarConsumidor('fila.auditoria', processar).catch(error => {
  console.error(require('../config/seguranca').sanitizar(error));
  process.exitCode = 1;
});
module.exports = { processar };
