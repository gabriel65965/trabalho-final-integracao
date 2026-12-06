const { randomUUID } = require('node:crypto');

// Estado do pedido e evento são gravados juntos: ou ficam os dois, ou nenhum.
function transacao(banco, operacao) {
  banco.exec('BEGIN IMMEDIATE');
  try {
    const resultado = operacao();
    banco.exec('COMMIT');
    return resultado;
  } catch (erro) {
    banco.exec('ROLLBACK');
    throw erro;
  }
}

function registrarEvento(banco, tipo, pedido) {
  const eventoId = randomUUID();
  const payload = {
    eventoId, tipo, pedidoId: pedido.id, donoId: pedido.dono_id, produtoId: pedido.produto_id,
    nomeProduto: pedido.nome_produto, quantidade: pedido.quantidade,
    status: pedido.status, motivo: pedido.erro, timestamp: new Date().toISOString()
  };
  banco.prepare('INSERT INTO eventos_pedidos_outbox (evento_id, payload, criado_em) VALUES (?, ?, ?)')
    .run(eventoId, JSON.stringify(payload), payload.timestamp);
}

function pendentes(banco) {
  // A sequência permite ao consumidor ignorar um estado mais antigo.
  return banco.prepare('SELECT id, payload FROM eventos_pedidos_outbox WHERE publicado_em IS NULL ORDER BY id LIMIT 50')
    .all().map(linha => ({ id: linha.id, evento: { ...JSON.parse(linha.payload), sequencia: linha.id } }));
}

function marcarPublicado(banco, id) {
  banco.prepare('UPDATE eventos_pedidos_outbox SET publicado_em = ? WHERE id = ?').run(new Date().toISOString(), id);
}

module.exports = { transacao, registrarEvento, pendentes, marcarPublicado };
