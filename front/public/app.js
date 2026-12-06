const reais = centavos => (centavos / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const situacoes = { OK: 'OK', AGUARDANDO: 'Aguardando', PENDENTE: 'Pendente', RECUSADO: 'Recusado', DIVERGENTE: 'Divergente' };
let usuario = null;
let ultimo = null;
let consulta = null;
const anterior = {};

// Só redesenha quando os dados mudam, para não perder foco ou seleção.
function mudou(nome, dados) {
  const texto = JSON.stringify(dados);
  if (anterior[nome] === texto) return false;
  anterior[nome] = texto;
  return true;
}
function vazio(corpo, colunas, texto) {
  const tr = criar('tr'); const td = criar('td', texto, 'vazio'); td.colSpan = colunas; tr.append(td); corpo.replaceChildren(tr);
}
// Texto para centavos, sem passar por ponto flutuante.
function centavos(texto) {
  const [inteiros, decimais = ''] = texto.trim().replace(',', '.').split('.');
  return Number(inteiros + decimais.padEnd(2, '0'));
}

function mostrarProdutos(lista) {
  const escolhido = $('produto').value;
  $('produto').replaceChildren(...lista.map(p => {
    const o = criar('option', `${p.nome} (saldo ${p.saldo})`); o.value = p.id; return o;
  }));
  if (lista.some(p => p.id === escolhido)) $('produto').value = escolhido;
  if (!lista.length) return vazio($('produtos'), 4, 'Nenhum produto cadastrado.');
  $('produtos').replaceChildren(...lista.map(p => {
    const tr = criar('tr'); const td = criar('td');
    if (usuario.papel === 'admin') {
      const botao = criar('button', 'Repor 5', 'pequeno');
      botao.type = 'button';
      botao.addEventListener('click', async () => {
        botao.disabled = true;
        try {
          await api(`produtos/${p.id}/entrada`, { corpo: { quantidade: 5 }, chave: crypto.randomUUID() });
          retorno('retorno-estoque', `Entrada de 5 unidades em ${p.nome}.`, 'bom');
        } catch (erro) { retorno('retorno-estoque', mensagem(erro), 'ruim'); }
        botao.disabled = false;
        atualizar();
      });
      td.append(botao);
    }
    tr.append(criar('td', p.nome), criar('td', reais(p.precoCentavos), 'num'), criar('td', p.saldo, p.saldo <= p.estoqueMinimo ? 'num baixo' : 'num'), td);
    return tr;
  }));
}

function mostrarPedidos(lista) {
  if (!lista.length) return vazio($('pedidos'), 5, 'Nenhum pedido recebido ainda.');
  $('pedidos').replaceChildren(...lista.map(p => {
    const tr = criar('tr'); const td = criar('td');
    td.append(criar('span', situacoes[p.situacao] || p.situacao, 'selo ' + p.situacao));
    const id = criar('td', p.pedidoId.slice(0, 8), 'codigo'); id.title = p.pedidoId;
    tr.append(td, criar('td', p.produto || 'Produto'), criar('td', p.quantidade, 'num'), criar('td', p.detalhe), id);
    return tr;
  }));
}

function mostrarResumo(resumo) {
  $('resumo').replaceChildren(...Object.keys(situacoes).map(s => {
    const div = criar('div', undefined, s); div.append(criar('dt', situacoes[s]), criar('dd', resumo[s] ?? 0)); return div;
  }));
}

async function atualizar() {
  // Uma consulta nova cancela a anterior, para resposta velha não sobrescrever a atual.
  consulta?.abort();
  const atual = consulta = new AbortController();
  try {
    const { dados } = await api('painel', { sinal: atual.signal });
    if (atual !== consulta) return;
    for (const [nome, ligado] of Object.entries(dados.servicos)) {
      $('st-' + nome).className = ligado ? 'ligado' : 'desligado';
      $('st-' + nome).title = ligado ? 'Conectado' : 'Desligado';
    }
    if (dados.produtos && mudou('produtos', dados.produtos)) mostrarProdutos(dados.produtos);
    if (dados.resumo && mudou('resumo', dados.resumo)) mostrarResumo(dados.resumo);
    if (dados.pedidos && mudou('pedidos', dados.pedidos)) mostrarPedidos(dados.pedidos);
    retorno('retorno-painel', '');
  } catch (erro) {
    if (atual === consulta && erro.status !== 401) retorno('retorno-painel', mensagem(erro), 'ruim');
  } finally { if (atual === consulta) consulta = null; }
}

async function enviarPedido(repetido) {
  const botoes = [$('form-pedido').querySelector('[type=submit]'), $('repetir')];
  botoes.forEach(b => { b.disabled = true; });
  retorno('retorno-pedido', 'Enviando pedido…');
  try {
    const { status, dados } = await api('pedidos', ultimo);
    const extra = repetido && status === 200 ? ' A mesma chave não gera segunda baixa.' : '';
    retorno('retorno-pedido', `HTTP ${status}: pedido ${dados.id.slice(0, 8)} confirmado, total ${reais(dados.totalCentavos)}.${extra}`, 'bom');
  } catch (erro) {
    const dica = [0, 503].includes(erro.status) ? ' Quando o serviço voltar, use Repetir com a mesma chave.' : '';
    retorno('retorno-pedido', mensagem(erro) + dica, 'ruim');
  }
  botoes.forEach(b => { b.disabled = false; });
  atualizar();
}

$('form-pedido').addEventListener('submit', e => {
  e.preventDefault();
  // Cada pedido novo recebe outra chave; repetir reaproveita chave e dados.
  ultimo = { chave: crypto.randomUUID(), corpo: { produtoId: $('produto').value, quantidade: Number($('quantidade').value) } };
  enviarPedido(false);
});
$('repetir').addEventListener('click', () => enviarPedido(true));
$('form-produto').addEventListener('submit', async e => {
  e.preventDefault();
  const botao = e.currentTarget.querySelector('button');
  botao.disabled = true;
  try {
    const { dados } = await api('produtos', { corpo: { nome: $('nome').value, precoCentavos: centavos($('preco').value), saldo: Number($('saldo').value) } });
    retorno('retorno-produto', `${dados.nome} cadastrado.`, 'bom');
    $('nome').value = '';
    await atualizar();
    $('produto').value = dados.id;
  } catch (erro) { retorno('retorno-produto', mensagem(erro), 'ruim'); }
  botao.disabled = false;
});

async function sair(caminho, corpo = {}) {
  try {
    await api(caminho, { corpo });
    location.replace('/login');
  } catch (erro) { retorno(caminho === 'logout' ? 'retorno-painel' : 'retorno-conta', mensagem(erro), 'ruim'); }
}
$('sair').addEventListener('click', () => sair('logout'));
$('sair-todos').addEventListener('click', () => sair('logout-todos'));
$('abrir-conta').addEventListener('click', () => { retorno('retorno-conta', ''); $('conta').showModal(); });
$('fechar-conta').addEventListener('click', () => $('conta').close());
$('form-senha').addEventListener('submit', e => { e.preventDefault(); sair('senha', { senha: $('senha-atual').value, senhaNova: $('senha-nova').value }); });
$('form-excluir').addEventListener('submit', e => { e.preventDefault(); sair('conta/excluir', { senha: $('senha-excluir').value }); });
$('conta').addEventListener('close', () => { $('form-senha').reset(); $('form-excluir').reset(); });

const nomesSituacao = { pendente: ['Pendente', 'PENDENTE'], aprovado: ['Aprovado', 'OK'], recusado: ['Recusado', 'RECUSADO'] };
let paginaUsuarios = 1;
function botaoDecisao(u, para, texto) {
  const b = criar('button', texto, 'pequeno'); b.type = 'button';
  b.setAttribute('aria-label', `${texto} ${u.nome}`);
  b.addEventListener('click', async () => {
    b.parentElement.querySelectorAll('button').forEach(x => { x.disabled = true; });
    try {
      await api(`usuarios/${u.id}/situacao`, { corpo: { de: u.situacao, para } });
      retorno('retorno-usuarios', `${u.nome}: ${nomesSituacao[para][0].toLowerCase()}.`, 'bom');
      mostrarAuditoria();
    } catch (erro) { retorno('retorno-usuarios', mensagem(erro), 'ruim'); }
    mostrarUsuarios();
  });
  return b;
}
async function mostrarUsuarios() {
  try {
    const { dados } = await api(`usuarios?limit=100&page=${paginaUsuarios}`);
    $('usuarios-anterior').hidden = paginaUsuarios === 1;
    $('usuarios-proxima').hidden = dados.length < 100;
    if (!dados.length) return vazio($('usuarios'), 5, 'Nenhum cliente nesta página.');
    $('usuarios').replaceChildren(...dados.map(u => {
      const tr = criar('tr'); const td = criar('td'); const decisao = criar('td', undefined, 'decisao');
      td.append(criar('span', nomesSituacao[u.situacao][0], 'selo ' + nomesSituacao[u.situacao][1]));
      if (u.situacao !== 'aprovado') decisao.append(botaoDecisao(u, 'aprovado', 'Aprovar'));
      if (u.situacao !== 'recusado') decisao.append(botaoDecisao(u, 'recusado', u.situacao === 'pendente' ? 'Recusar' : 'Bloquear'));
      tr.append(criar('td', u.nome), criar('td', u.email), td, criar('td', new Date(u.criadoEm).toLocaleString('pt-BR')), decisao);
      return tr;
    }));
  } catch (erro) { if (erro.status !== 401) retorno('retorno-usuarios', mensagem(erro), 'ruim'); }
}
$('ver-usuarios').addEventListener('click', () => { retorno('retorno-usuarios', ''); mostrarUsuarios(); });
$('usuarios-anterior').addEventListener('click', () => { paginaUsuarios--; mostrarUsuarios(); });
$('usuarios-proxima').addEventListener('click', () => { paginaUsuarios++; mostrarUsuarios(); });

async function mostrarAuditoria() {
  try {
    const { dados } = await api('auditoria?limit=50');
    $('auditoria').replaceChildren(...dados.map(a => {
      const tr = criar('tr');
      tr.append(criar('td', new Date(a.quando).toLocaleString('pt-BR')), criar('td', a.acao), criar('td', a.resultado),
        criar('td', a.usuarioId ? a.usuarioId.slice(0, 8) : '', 'codigo'), criar('td', a.detalhe || ''));
      return tr;
    }));
  } catch (erro) { vazio($('auditoria'), 5, mensagem(erro)); }
}
$('ver-auditoria').addEventListener('click', mostrarAuditoria);

(async () => {
  try {
    usuario = (await api('sessao')).dados;
  } catch (erro) {
    if (erro.status !== 401) document.body.append(criar('p', mensagem(erro), 'retorno ruim solto'));
    return;
  }
  const admin = usuario.papel === 'admin';
  $('quem').textContent = admin ? `${usuario.nome} (admin)` : usuario.nome;
  // Esconder é só conveniência: quem autoriza é o servidor.
  $('form-produto').hidden = $('area-auditoria').hidden = $('area-usuarios').hidden = !admin;
  $('form-excluir').hidden = admin;
  if (admin) { $('titulo-monitor').textContent = 'Pedidos de todos os clientes'; mostrarAuditoria(); mostrarUsuarios(); }
  $('area').hidden = false;
  mostrarResumo({});
  vazio($('pedidos'), 5, 'Carregando…');
  vazio($('produtos'), 4, 'Carregando…');
  atualizar();
  setInterval(() => { if (!consulta && !document.hidden) atualizar(); }, 2000);
})();
