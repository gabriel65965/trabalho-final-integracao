const { randomUUID } = require('node:crypto');
const { transacao, registrarEvento } = require('./outbox');

// Toda leitura ou escrita de pedido passa por aqui, com a posse dentro da consulta.
// Admin é a única exceção, explícita, e só para leitura.
function criarRepositorio(banco) {
  const porId = id => banco.prepare('SELECT * FROM pedidos WHERE id = ?').get(id);
  // Só altera pedido ainda PENDENTE e do próprio dono. Zero linhas = nada gravado.
  function mudar(id, dono, tipo, campos) {
    return transacao(banco, () => {
      const { changes } = banco.prepare(`UPDATE pedidos SET status = ?, erro = ?, http_status = ?, confirmado_em = ?
        WHERE id = ? AND dono_id = ? AND status = 'PENDENTE'`).run(campos.status, campos.erro, campos.http, campos.confirmadoEm, id, dono);
      if (changes !== 1) throw new Error('O pedido mudou durante o processamento.');
      registrarEvento(banco, tipo, porId(id));
      return porId(id);
    });
  }
  return {
    ver(id, quem) {
      if (quem.papel === 'admin') return porId(id);
      return banco.prepare('SELECT * FROM pedidos WHERE id = ? AND dono_id = ?').get(id, quem.id);
    },
    listar(quem, { limit, offset }) {
      const ordem = 'ORDER BY criado_em DESC, id LIMIT ? OFFSET ?';
      if (quem.papel === 'admin') return banco.prepare(`SELECT * FROM pedidos ${ordem}`).all(limit, offset);
      return banco.prepare(`SELECT * FROM pedidos WHERE dono_id = ? ${ordem}`).all(quem.id, limit, offset);
    },
    porChave(chave, dono) {
      return banco.prepare('SELECT * FROM pedidos WHERE chave = ? AND dono_id = ?').get(chave, dono);
    },
    criar(dono, chave, produtoId, quantidade) {
      // O ID é do servidor. A chave do cliente só vale dentro da conta dele.
      const id = randomUUID();
      return transacao(banco, () => {
        banco.prepare("INSERT INTO pedidos (id, dono_id, chave, produto_id, quantidade, status, criado_em) VALUES (?, ?, ?, ?, ?, 'PENDENTE', ?)")
          .run(id, dono, chave, produtoId, quantidade, new Date().toISOString());
        registrarEvento(banco, 'pedido.criado', porId(id));
        return porId(id);
      });
    },
    fotografar(id, dono, produto) {
      banco.prepare('UPDATE pedidos SET nome_produto = ?, preco_centavos = ? WHERE id = ? AND dono_id = ?').run(produto.nome, produto.preco_centavos, id, dono);
      return porId(id);
    },
    confirmar: (id, dono) => mudar(id, dono, 'pedido.confirmado', { status: 'CONFIRMADO', erro: null, http: 200, confirmadoEm: new Date().toISOString() }),
    falhar: (id, dono, status, erro) => mudar(id, dono, status === 'RECUSADO' ? 'pedido.recusado' : 'pedido.pendente',
      { status, erro: erro.message, http: erro.status, confirmadoEm: null }),
    pronto: () => banco.prepare('SELECT 1 AS ok').get().ok === 1
  };
}

module.exports = { criarRepositorio };
