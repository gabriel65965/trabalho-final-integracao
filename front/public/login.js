function alternar(cadastro) {
  $('form-login').hidden = cadastro;
  $('form-cadastro').hidden = !cadastro;
  $(cadastro ? 'c-nome' : 'email').focus();
}
$('abrir-cadastro').addEventListener('click', () => alternar(true));
$('abrir-login').addEventListener('click', () => alternar(false));

async function enviar(form, id, operacao) {
  const botao = form.querySelector('[type=submit]');
  botao.disabled = true;
  retorno(id, 'Aguarde…');
  try { await operacao(); } catch (erro) {
    retorno(id, [401, 403].includes(erro.status) ? erro.message : mensagem(erro), 'ruim');
    if (erro.problema?.codigoNecessario) { $('campo-codigo').hidden = false; $('codigo').focus(); }
  } finally { botao.disabled = false; }
}

$('form-login').addEventListener('submit', e => {
  e.preventDefault();
  enviar(e.currentTarget, 'retorno-login', async () => {
    const corpo = { email: $('email').value, senha: $('senha').value };
    if ($('codigo').value) corpo.codigo = $('codigo').value;
    await api('login', { corpo });
    location.replace('/');
  });
});
$('form-cadastro').addEventListener('submit', e => {
  e.preventDefault();
  enviar(e.currentTarget, 'retorno-cadastro', async () => {
    const { dados } = await api('cadastro', { corpo: { nome: $('c-nome').value, email: $('c-email').value, senha: $('c-senha').value } });
    $('email').value = $('c-email').value;
    $('form-cadastro').reset();
    retorno('retorno-cadastro', '');
    alternar(false);
    retorno('retorno-login', dados.mensagem, 'bom');
  });
});
