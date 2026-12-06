const supabase = require('../config/database');
const { iniciarConsumidor } = require('../services/consumidor');

async function processar(evento) {
  if (evento.saldoAtual > evento.estoqueMinimo) return;
  const { data, error } = await supabase.from('alertas_reposicao').upsert({
    evento_id: evento.eventoId,
    produto_id: evento.produtoId,
    saldo_atual: evento.saldoAtual,
    estoque_minimo: evento.estoqueMinimo,
    status: 'PENDENTE',
    criado_em: evento.timestamp
  }, { onConflict: 'evento_id', ignoreDuplicates: true }).select('id');
  if (error) throw error;
  if (data.length) console.log(JSON.stringify({
    servico: 'compras', notificacao: 'estoque_critico', eventoId: evento.eventoId,
    produtoId: evento.produtoId, nomeProduto: evento.nomeProduto,
    saldoAtual: evento.saldoAtual, estoqueMinimo: evento.estoqueMinimo
  }));
}

if (require.main === module) iniciarConsumidor('fila.compras', processar).catch(error => {
  console.error(require('../config/seguranca').sanitizar(error));
  process.exitCode = 1;
});
module.exports = { processar };
