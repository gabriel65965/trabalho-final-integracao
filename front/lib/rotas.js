const { createHash } = require('node:crypto');
const { setTimeout: esperar } = require('node:timers/promises');
const { Problema, validar, paginar, uuid } = require('../config/seguranca');

const texto = (min, max) => v => typeof v === 'string' && v.length <= max && v.trim().length >= min;
const inteiro = (min, max) => v => Number.isInteger(v) && v >= min && v <= max;
const esquemas = {
  nome: { valido: texto(2, 80), motivo: 'De 2 a 80 caracteres' },
  email: { valido: v => texto(5, 254)(v) && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim()), motivo: 'E-mail inválido' },
  senhaNova: { valido: v => texto(10, 128)(v), motivo: 'De 10 a 128 caracteres' },
  senha: { valido: v => typeof v === 'string' && v.length >= 1 && v.length <= 128, motivo: 'Informe a senha' }
};
const inexistente = () => new Problema(404, 'Nenhum registro corresponde ao identificador informado.');
const CONTAS = ['cliente', 'admin'];
// Só o que a chamada precisa: o corpo recebido do navegador nunca é repassado inteiro.
const base = ({ usuario, traceId }) => ({ usuario, traceId });

// Cada rota declara a proteção. `papeis: 'publica'` é a única forma de abrir uma rota.
function criarRotas({ contas, chamar, limites, atraso, dormir = esperar }) {
  function exigirChave(req) {
    const chave = req.headers['idempotency-key']?.toLowerCase();
    if (!uuid.test(chave || '')) throw new Problema(400, 'Envie Idempotency-Key com um UUID.');
    return chave;
  }
  async function produtoPublico(ctx, publicId) {
    if (!uuid.test(publicId || '')) throw inexistente();
    return (await chamar('estoque', `/produtos/publico/${publicId.toLowerCase()}`, base(ctx))).dados;
  }
  const dtoProduto = p => ({ id: p.public_id, nome: p.nome, precoCentavos: p.preco_centavos, saldo: p.estoque, estoqueMinimo: p.estoque_minimo });
  const dtoPedido = p => ({
    id: p.id, produto: p.nome_produto, quantidade: p.quantidade, precoUnitarioCentavos: p.preco_unitario_centavos,
    totalCentavos: p.total_centavos, status: p.status, motivo: p.erro, criadoEm: p.criado_em, confirmadoEm: p.confirmado_em
  });
  const traduzir = erro => {
    if (erro instanceof Problema && erro.extensoes.pedido) erro.extensoes = { ...erro.extensoes, pedido: dtoPedido(erro.extensoes.pedido) };
    return erro;
  };
  function dtoMonitor(m, nomes) {
    return { pedidoId: m.pedido_id, situacao: m.situacao, detalhe: m.detalhe, produto: nomes.get(m.produto_id) || null, quantidade: m.quantidade, atualizadoEm: m.atualizado_em };
  }
  async function auditado(ctx, acao, alvo, detalhe, operacao) {
    const registro = { usuario: ctx.usuario.id, acao, alvo, detalhe, traceId: ctx.traceId };
    contas.auditar({ ...registro, resultado: 'iniciado' });
    try {
      const r = await operacao();
      contas.auditar({ ...registro, resultado: 'ok' });
      return r;
    } catch (erro) {
      contas.auditar({ ...registro, resultado: `recusado:${erro.status || 500}` });
      throw traduzir(erro);
    }
  }
  function limitar(limite, chave) {
    const segundos = limite(chave);
    if (segundos) throw new Problema(429, 'Muitas tentativas. Aguarde e tente novamente.', { retryAfter: segundos });
  }
  // Senha errada em conta já autenticada também é tentativa: mesmos limites do login.
  async function comSenha(ctx, operacao) {
    limitar(limites.autenticacao, ctx.ip);
    const id = `conta:${ctx.usuario.id}`;
    atraso.contar(id);
    await dormir(atraso.espera(id));
    if (!await operacao()) throw new Problema(400, 'Há campos inválidos.', { invalidParams: [{ name: 'senha', reason: 'Senha atual incorreta' }] });
    atraso.zerar(id);
  }

  return [
    { metodo: 'GET', caminho: /^\/healthz$/, papeis: 'publica', executar: () => ({ status: 'vivo' }) },
    { metodo: 'GET', caminho: /^\/readyz$/, papeis: 'publica', executar: () => { contas.auditoria({ limit: 1, offset: 0 }); return { status: 'pronto' }; } },
    { metodo: 'POST', caminho: /^\/api\/login$/, papeis: 'publica', async executar(ctx) {
      limitar(limites.autenticacao, ctx.ip);
      const dados = validar(ctx.corpo, { email: esquemas.email, senha: esquemas.senha, codigo: { valido: v => typeof v === 'string' && /^\d{6}$/.test(v), motivo: 'Seis dígitos', opcional: true } });
      const id = contas.resumir(contas.normalizar(dados.email));
      atraso.contar(id);
      await dormir(atraso.espera(id));
      const r = await contas.autenticar(dados);
      contas.auditar({ usuario: r.id, acao: 'login', resultado: r.resultado, traceId: ctx.traceId });
      if (r.resultado === 'sem_segundo_fator') throw new Problema(403, 'Esta conta exige segundo fator. Configure-o no servidor.');
      if (r.resultado === 'codigo') throw new Problema(401, 'Informe o código do aplicativo autenticador.', { codigoNecessario: true });
      if (r.resultado === 'pendente') throw new Problema(403, 'Seu cadastro aguarda a aprovação do administrador.');
      if (r.resultado === 'recusado') throw new Problema(403, 'Seu acesso não foi liberado. Fale com o administrador.');
      if (r.resultado !== 'ok') throw new Problema(401, 'E-mail, senha ou código inválido.');
      atraso.zerar(id);
      if (ctx.token) contas.encerrar(ctx.token);
      ctx.gravarSessao(r.token);
      const u = contas.sessao(r.token);
      return { nome: u.nome, papel: u.papel };
    } },
    { metodo: 'POST', caminho: /^\/api\/cadastro$/, papeis: 'publica', async executar(ctx) {
      limitar(limites.cadastro, ctx.ip);
      const dados = validar(ctx.corpo, { nome: esquemas.nome, email: esquemas.email, senha: esquemas.senhaNova });
      const id = contas.resumir(contas.normalizar(dados.email));
      atraso.contar(`cadastro:${id}`);
      await dormir(atraso.espera(`cadastro:${id}`));
      // Papel e situação nunca vêm do cliente: a conta nasce pendente. E-mail já usado recebe a mesma resposta.
      const criado = await contas.cadastrar({ nome: dados.nome, email: dados.email, senha: dados.senha });
      contas.auditar({ usuario: criado, acao: 'cadastro', resultado: criado ? 'ok' : 'ignorado', traceId: ctx.traceId });
      ctx.status = 202;
      return { mensagem: 'Cadastro recebido. Se o e-mail estiver disponível, a conta aguardará a aprovação do administrador.' };
    } },
    { metodo: 'POST', caminho: /^\/api\/logout$/, papeis: CONTAS, executar(ctx) {
      contas.encerrar(ctx.token);
      contas.auditar({ usuario: ctx.usuario.id, acao: 'logout', resultado: 'ok', traceId: ctx.traceId });
      ctx.gravarSessao(null); ctx.status = 204;
    } },
    { metodo: 'POST', caminho: /^\/api\/logout-todos$/, papeis: CONTAS, executar(ctx) {
      contas.encerrarTodas(ctx.usuario.id);
      contas.auditar({ usuario: ctx.usuario.id, acao: 'logout_todos', resultado: 'ok', traceId: ctx.traceId });
      ctx.gravarSessao(null); ctx.status = 204;
    } },
    { metodo: 'POST', caminho: /^\/api\/senha$/, papeis: CONTAS, async executar(ctx) {
      const { senha, senhaNova } = validar(ctx.corpo, { senha: esquemas.senha, senhaNova: esquemas.senhaNova });
      await comSenha(ctx, () => contas.trocarSenha(ctx.usuario.id, senha, senhaNova));
      contas.auditar({ usuario: ctx.usuario.id, acao: 'troca_senha', resultado: 'ok', traceId: ctx.traceId });
      ctx.gravarSessao(null); ctx.status = 204;
    } },
    { metodo: 'POST', caminho: /^\/api\/conta\/excluir$/, papeis: ['cliente'], async executar(ctx) {
      const { senha } = validar(ctx.corpo, { senha: esquemas.senha });
      await comSenha(ctx, () => contas.excluir(ctx.usuario.id, senha));
      contas.auditar({ usuario: ctx.usuario.id, acao: 'conta_excluida', resultado: 'ok', traceId: ctx.traceId });
      ctx.gravarSessao(null); ctx.status = 204;
    } },
    { metodo: 'GET', caminho: /^\/api\/sessao$/, papeis: CONTAS, executar: ctx => ({ nome: ctx.usuario.nome, papel: ctx.usuario.papel }) },
    { metodo: 'GET', caminho: /^\/api\/painel$/, papeis: CONTAS, passiva: true, async executar(ctx) {
      const rapido = { ...base(ctx), prazo: 6000 };
      const [e, p, r, m] = await Promise.allSettled([
        chamar('estoque', '/produtos?limit=100', rapido), chamar('pedidos', '/pedidos?limit=1', rapido),
        chamar('monitor', '/resumo', rapido), chamar('monitor', '/pedidos?limit=50', rapido)
      ]);
      const ok = x => x.status === 'fulfilled';
      const produtos = ok(e) ? e.value.dados : null;
      const nomes = new Map((produtos || []).map(x => [x.id, x.nome]));
      return {
        servicos: { estoque: ok(e), pedidos: ok(p), monitor: ok(r), rabbitmq: ok(r) && r.value.dados.rabbitmq === 'conectado' },
        produtos: produtos && produtos.map(dtoProduto), resumo: ok(r) ? r.value.dados.resumo : null,
        pedidos: ok(m) ? m.value.dados.map(x => dtoMonitor(x, nomes)) : null
      };
    } },
    { metodo: 'GET', caminho: /^\/api\/produtos$/, papeis: CONTAS, async executar(ctx) {
      paginar(ctx.query);
      return (await chamar('estoque', `/produtos?${new URLSearchParams(ctx.query)}`, base(ctx))).dados.map(dtoProduto);
    } },
    { metodo: 'GET', caminho: /^\/api\/produtos\/([^/]+)$/, papeis: CONTAS, executar: async ctx => dtoProduto(await produtoPublico(ctx, ctx.params[0])) },
    { metodo: 'POST', caminho: /^\/api\/produtos$/, papeis: ['admin'], async executar(ctx) {
      const d = validar(ctx.corpo, {
        nome: { valido: texto(1, 80), motivo: 'De 1 a 80 caracteres' },
        precoCentavos: { valido: inteiro(0, 999999999), motivo: 'Preço inválido' },
        saldo: { valido: inteiro(0, 1000000), motivo: 'Inteiro de 0 a 1000000' }
      });
      const r = await auditado(ctx, 'produto_cadastrado', null, `saldo=${d.saldo};precoCentavos=${d.precoCentavos}`, () =>
        chamar('estoque', '/produtos', { ...base(ctx), corpo: { nome: d.nome, preco_centavos: d.precoCentavos, estoque: d.saldo } }));
      ctx.status = 201;
      return dtoProduto(r.dados);
    } },
    { metodo: 'POST', caminho: /^\/api\/produtos\/([^/]+)\/entrada$/, papeis: ['admin'], async executar(ctx) {
      const { quantidade } = validar(ctx.corpo, { quantidade: { valido: inteiro(1, 1000000), motivo: 'Inteiro de 1 a 1000000' } });
      const chave = exigirChave(ctx.req);
      const p = await produtoPublico(ctx, ctx.params[0]);
      // A chave é presa ao usuário: não colide com a de outra pessoa nem com o ID de um pedido.
      const h = createHash('sha256').update(`entrada:${ctx.usuario.id}:${chave}`).digest('hex');
      const presa = `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
      const r = await auditado(ctx, 'estoque_entrada', p.public_id, `quantidade=${quantidade}`, () =>
        chamar('estoque', `/produtos/${p.id}/movimentar`, { ...base(ctx), corpo: { tipo: 'ENTRADA', quantidade }, chaveIdempotencia: presa }));
      return { saldo: r.dados.evento.saldoAtual };
    } },
    { metodo: 'POST', caminho: /^\/api\/pedidos$/, papeis: CONTAS, async executar(ctx) {
      const d = validar(ctx.corpo, {
        produtoId: { valido: v => typeof v === 'string' && uuid.test(v), motivo: 'UUID do produto' },
        quantidade: { valido: inteiro(1, 1000000), motivo: 'Inteiro de 1 a 1000000' }
      });
      const chaveIdempotencia = exigirChave(ctx.req);
      const p = await produtoPublico(ctx, d.produtoId);
      const r = await auditado(ctx, 'pedido', p.public_id, `quantidade=${d.quantidade}`, () =>
        chamar('pedidos', '/pedidos', { ...base(ctx), corpo: { produto_id: p.id, quantidade: d.quantidade }, chaveIdempotencia }));
      ctx.status = r.status;
      return dtoPedido(r.dados);
    } },
    { metodo: 'GET', caminho: /^\/api\/pedidos$/, papeis: CONTAS, async executar(ctx) {
      paginar(ctx.query);
      return (await chamar('pedidos', `/pedidos?${new URLSearchParams(ctx.query)}`, base(ctx))).dados.map(dtoPedido);
    } },
    { metodo: 'GET', caminho: /^\/api\/pedidos\/([^/]+)$/, papeis: CONTAS, async executar(ctx) {
      if (!uuid.test(ctx.params[0])) throw inexistente();
      return dtoPedido((await chamar('pedidos', `/pedidos/${ctx.params[0]}`, base(ctx))).dados);
    } },
    { metodo: 'GET', caminho: /^\/api\/monitor\/([^/]+)$/, papeis: CONTAS, async executar(ctx) {
      if (!uuid.test(ctx.params[0])) throw inexistente();
      return dtoMonitor((await chamar('monitor', `/pedidos/${ctx.params[0]}`, base(ctx))).dados, new Map());
    } },
    { metodo: 'GET', caminho: /^\/api\/usuarios$/, papeis: ['admin'], passiva: true, executar: ctx => contas.listarClientes(paginar(ctx.query)) },
    { metodo: 'POST', caminho: /^\/api\/usuarios\/([^/]+)\/situacao$/, papeis: ['admin'], executar(ctx) {
      const { de, para } = validar(ctx.corpo, {
        de: { valido: v => ['pendente', 'aprovado', 'recusado'].includes(v), motivo: 'pendente, aprovado ou recusado' },
        para: { valido: v => ['aprovado', 'recusado'].includes(v), motivo: 'aprovado ou recusado' }
      });
      if (!uuid.test(ctx.params[0])) throw inexistente();
      const r = contas.decidir({ id: ctx.params[0].toLowerCase(), de, para, admin: ctx.usuario.id, traceId: ctx.traceId });
      if (r === 'inexistente') throw inexistente();
      if (r === 'conflito') throw new Problema(409, 'A situação desta conta mudou. Atualize a lista e decida de novo.');
      ctx.status = 204;
    } },
    { metodo: 'GET', caminho: /^\/api\/auditoria$/, papeis: ['admin'], executar: ctx => contas.auditoria(paginar(ctx.query)) }
  ];
}

module.exports = { criarRotas };
