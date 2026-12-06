const { ErroEstoque } = require('../services/estoqueClient');
const { Problema, validar, paginar, uuid } = require('../config/seguranca');

const positivo = v => Number.isSafeInteger(v) && v > 0;

function apresentar(p) {
  return {
    id: p.id, produto_id: p.produto_id, nome_produto: p.nome_produto, quantidade: p.quantidade,
    preco_unitario_centavos: p.preco_centavos,
    total_centavos: p.preco_centavos === null ? null : p.preco_centavos * p.quantidade,
    status: p.status, erro: p.erro, criado_em: p.criado_em, confirmado_em: p.confirmado_em
  };
}

function criarController(repositorio, estoque) {
  const emProcessamento = new Set();
  return {
    listar(req, res) {
      res.json(repositorio.listar(req.identidade, paginar(req.query)).map(apresentar));
    },
    getById(req, res) {
      const pedido = uuid.test(req.params.id) && repositorio.ver(req.params.id.toLowerCase(), req.identidade);
      // Inexistente e de outra pessoa: a mesma resposta.
      if (!pedido) throw new Problema(404, 'Nenhum registro corresponde ao identificador informado.');
      res.json(apresentar(pedido));
    },
    async store(req, res) {
      const { produto_id, quantidade } = validar(req.body, {
        produto_id: { valido: positivo, motivo: 'Inteiro positivo' },
        quantidade: { valido: v => positivo(v) && v <= 1000000, motivo: 'Inteiro de 1 a 1000000' }
      });
      const chave = req.headers['idempotency-key']?.toLowerCase();
      if (!uuid.test(chave || '')) throw new Problema(400, 'Envie Idempotency-Key com um UUID.');
      const dono = req.identidade.id;
      let pedido = repositorio.porChave(chave, dono);
      const novo = !pedido;
      if (pedido && (pedido.produto_id !== produto_id || pedido.quantidade !== quantidade)) {
        throw new Problema(409, 'Esta Idempotency-Key já identifica outro pedido.');
      }
      if (pedido?.status === 'CONFIRMADO') return res.json(apresentar(pedido));
      if (pedido?.status === 'RECUSADO') throw new Problema(pedido.http_status, pedido.erro, { pedido: apresentar(pedido) });
      if (pedido && emProcessamento.has(pedido.id)) {
        throw new Problema(409, 'Este pedido está sendo processado. Consulte seu status antes de tentar novamente.', { pedido: apresentar(pedido) });
      }
      if (novo) pedido = repositorio.criar(dono, chave, produto_id, quantidade);
      emProcessamento.add(pedido.id);
      try {
        // O preço é uma fotografia do catálogo na primeira tentativa.
        // Não recusamos por saldo consultado: a transação no estoque decide.
        if (pedido.nome_produto === null) {
          pedido = repositorio.fotografar(pedido.id, dono, await estoque.consultar(produto_id, req.traceId));
        }
        await estoque.baixar(pedido, req.traceId);
        pedido = repositorio.confirmar(pedido.id, dono);
        return res.status(novo ? 201 : 200).json(apresentar(pedido));
      } catch (erro) {
        if (!(erro instanceof ErroEstoque)) throw erro;
        pedido = repositorio.falhar(pedido.id, dono, [404, 409].includes(erro.status) ? 'RECUSADO' : 'PENDENTE', erro);
        throw new Problema(erro.status, erro.message, { pedido: apresentar(pedido) });
      } finally {
        emProcessamento.delete(pedido.id);
      }
    },
    pronto(req, res) {
      if (!repositorio.pronto()) throw new Problema(503, 'Serviço ainda não está pronto.');
      res.json({ status: 'pronto' });
    }
  };
}

module.exports = { criarController };
