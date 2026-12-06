const { emitirToken } = require('../config/seguranca');

class ErroEstoque extends Error {
  constructor(status, mensagem) { super(mensagem); this.status = status; }
}

function criarCliente(estoqueUrl, chave, timeoutMs = 15000) {
  const base = estoqueUrl.replace(/\/$/, '');

  async function requisitar(caminho, traceId, opcoes = {}) {
    let resposta; let dados;
    try {
      resposta = await fetch(base + caminho, {
        ...opcoes, redirect: 'error',
        headers: {
          Accept: 'application/json', 'X-Request-Id': traceId, ...opcoes.headers,
          Authorization: `Bearer ${emitirToken(chave, { iss: 'pedidos', aud: 'estoque', sub: 'pedidos', papel: 'servico' })}`
        },
        signal: AbortSignal.timeout(timeoutMs)
      });
      dados = await resposta.json();
    } catch {
      throw new ErroEstoque(503, 'Não foi possível obter a confirmação da API de estoque.');
    }
    // Um 404 sem o código do Estoque indica URL errada, não produto ausente.
    if (resposta.status === 404 && dados?.codigo === 'PRODUTO_NAO_ENCONTRADO') throw new ErroEstoque(404, 'Produto não encontrado.');
    if (resposta.status === 409) throw new ErroEstoque(409, 'Estoque insuficiente ou movimentação em conflito.');
    if (!resposta.ok) throw new ErroEstoque(503, 'A API de estoque está indisponível.');
    return dados;
  }

  return {
    async consultar(id, traceId) {
      const p = await requisitar(`/produtos/${id}`, traceId);
      if (p?.id !== id || typeof p.nome !== 'string' || !Number.isSafeInteger(p.preco_centavos) || p.preco_centavos < 0) {
        throw new ErroEstoque(503, 'A API de estoque retornou um produto inválido.');
      }
      return p;
    },
    async baixar(pedido, traceId) {
      const dados = await requisitar(`/produtos/${pedido.produto_id}/movimentar`, traceId, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': pedido.id },
        body: JSON.stringify({ tipo: 'SAIDA', quantidade: pedido.quantidade })
      });
      const e = dados?.evento;
      if (!e || e.eventoId !== pedido.id || e.produtoId !== pedido.produto_id ||
          e.tipo !== 'SAIDA' || e.quantidadeMovimentada !== pedido.quantidade ||
          !Number.isInteger(e.saldoAtual) || e.saldoAtual < 0) {
        throw new ErroEstoque(503, 'A API de estoque não retornou uma confirmação válida.');
      }
    }
  };
}

module.exports = { criarCliente, ErroEstoque };
