const supabase = require('../config/database');
const { iniciarConsumidor } = require('../services/consumidor');

async function processar(evento) {
  let operacao;
  // Conferir o saldo atual impede que um evento atrasado reverta a vitrine.
  if (evento.saldoAtual === 0) {
    operacao = supabase.from('produtos').update({ disponivel: false })
      .eq('id', evento.produtoId).eq('estoque', 0);
  } else if (evento.tipo === 'ENTRADA') {
    operacao = supabase.from('produtos').update({ disponivel: true })
      .eq('id', evento.produtoId).gt('estoque', 0);
  } else {
    return;
  }
  const { error } = await operacao;
  if (error) throw error;
}

if (require.main === module) iniciarConsumidor('fila.vitrine', processar).catch(error => {
  console.error(require('../config/seguranca').sanitizar(error));
  process.exitCode = 1;
});
module.exports = { processar };
