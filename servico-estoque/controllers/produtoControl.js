const { randomUUID } = require('node:crypto');
const { Problema, validar, paginar, uuid } = require('../config/seguranca');
const { paraCentavos, paraDecimal } = require('../services/dinheiro');

const colunas = 'id,public_id,nome,preco,estoque,estoque_minimo,disponivel';
const inteiro = (minimo, maximo = 2147483647) => v => Number.isInteger(v) && v >= minimo && v <= maximo;
const ausente = () => new Problema(404, 'Nenhum registro corresponde ao identificador informado.', { codigo: 'PRODUTO_NAO_ENCONTRADO' });

// DTO: lista fechada do que o serviço promete, independente das colunas da tabela.
function apresentar(p) {
  return {
    id: p.id, public_id: p.public_id, nome: p.nome, preco_centavos: paraCentavos(p.preco),
    estoque: p.estoque, estoque_minimo: p.estoque_minimo, disponivel: p.disponivel
  };
}

function criarController(supabase) {
  function conferir({ data, error }) {
    if (error) throw new Problema(503, 'Não foi possível acessar os dados de estoque.');
    return data;
  }
  function idProduto(req) {
    const id = Number(req.params.id);
    if (!/^\d{1,16}$/.test(req.params.id) || !Number.isSafeInteger(id) || id <= 0) throw new Problema(400, 'Informe um ID de produto inteiro positivo.');
    return id;
  }

  async function getProdutos(req, res) {
    const { limit, offset } = paginar(req.query);
    const data = conferir(await supabase.from('produtos').select(colunas).order('id', { ascending: false }).range(offset, offset + limit - 1));
    return res.json(data.map(apresentar));
  }

  async function getById(req, res) {
    const data = conferir(await supabase.from('produtos').select(colunas).eq('id', idProduto(req)).maybeSingle());
    if (!data) throw ausente();
    return res.json(apresentar(data));
  }

  async function getPublico(req, res) {
    if (!uuid.test(req.params.publicId)) throw ausente();
    const data = conferir(await supabase.from('produtos').select(colunas).eq('public_id', req.params.publicId.toLowerCase()).maybeSingle());
    if (!data) throw ausente();
    return res.json(apresentar(data));
  }

  async function store(req, res) {
    const p = validar(req.body, {
      nome: { valido: v => typeof v === 'string' && v.trim().length > 0 && v.trim().length <= 80, motivo: 'Texto de 1 a 80 caracteres' },
      preco_centavos: { valido: inteiro(0, 999999999), motivo: 'Inteiro em centavos, não negativo' },
      estoque: { valido: inteiro(0), motivo: 'Inteiro não negativo' },
      estoque_minimo: { valido: inteiro(0), motivo: 'Inteiro não negativo', opcional: true }
    });
    const data = conferir(await supabase.from('produtos').insert([{
      nome: p.nome.trim(), preco: paraDecimal(p.preco_centavos), estoque: p.estoque,
      estoque_minimo: p.estoque_minimo ?? 5, disponivel: p.estoque > 0
    }]).select(colunas));
    return res.status(201).json(apresentar(data[0]));
  }

  async function deletaProduto(req, res) {
    const { data, error } = await supabase.from('produtos').delete().eq('id', idProduto(req)).select('id');
    if (error?.code === '23503') throw new Problema(409, 'O produto possui histórico e não pode ser removido.');
    if (!conferir({ data, error }).length) throw ausente();
    return res.status(204).end();
  }

  async function movimentar(req, res) {
    const produtoId = idProduto(req);
    const { tipo, quantidade } = validar(req.body, {
      tipo: { valido: v => ['ENTRADA', 'SAIDA'].includes(v), motivo: 'ENTRADA ou SAIDA' },
      quantidade: { valido: inteiro(1), motivo: 'Inteiro positivo' }
    });
    // O serviço de Pedidos só dá baixa; repor estoque é decisão de administrador.
    if (req.identidade.papel === 'servico' && tipo !== 'SAIDA') throw new Problema(403, 'Seu papel não permite esta operação.');
    const chave = req.headers['idempotency-key'];
    if (chave !== undefined && !uuid.test(chave)) throw new Problema(400, 'Idempotency-Key deve ser um UUID.');
    const eventoId = chave ? chave.toLowerCase() : randomUUID();

    // A outbox participa da mesma transação que o saldo. O UUID único
    // também impede duas baixas se requisições iguais chegarem juntas.
    async function repeticao() {
      const anterior = conferir(await supabase.from('eventos_estoque_outbox').select('payload').eq('evento_id', eventoId).maybeSingle());
      if (!anterior) return false;
      const evento = anterior.payload;
      if (evento.produtoId !== produtoId || evento.tipo !== tipo || evento.quantidadeMovimentada !== quantidade) {
        throw new Problema(409, 'Esta Idempotency-Key já foi usada para outra movimentação.');
      }
      res.json({ evento });
      return true;
    }
    if (chave && await repeticao()) return;
    const { data, error } = await supabase.rpc('movimentar_estoque', {
      p_produto_id: produtoId, p_tipo: tipo, p_quantidade: quantidade, p_evento_id: eventoId
    });
    if (chave && error && await repeticao()) return;
    if (error?.code === 'P0002') throw ausente();
    if (error?.code === 'P0001') throw new Problema(409, 'Estoque insuficiente.');
    if (['22023', '22003'].includes(error?.code)) throw new Problema(400, 'A movimentação excede os limites permitidos.');
    res.json({ evento: conferir({ data, error }) });
  }

  async function pronto(req, res) {
    const data = conferir(await supabase.from('migracoes_estoque').select('versao').eq('versao', 2).maybeSingle());
    if (!data) throw new Problema(503, 'Serviço ainda não está pronto.');
    res.json({ status: 'pronto' });
  }

  return { getProdutos, getById, getPublico, store, deletaProduto, movimentar, pronto };
}

module.exports = { criarController };
