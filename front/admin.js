// npm run admin: cria administrador. A senha é digitada aqui e não passa por argumento nem arquivo.
const { randomBytes } = require('node:crypto');
const { createInterface } = require('node:readline');
const { carregar } = require('./lib/config');
const { abrirBanco } = require('./lib/banco');
const { criarContas } = require('./lib/contas');
const { base32, cifrar, verificarCodigo } = require('./lib/totp');

function perguntar(texto, oculto = false) {
  return new Promise(resolve => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    if (oculto) rl._writeToOutput = s => { if (s.includes(texto)) process.stdout.write(texto); };
    rl.question(texto, r => { rl.close(); if (oculto) process.stdout.write('\n'); resolve(r); });
  });
}

(async () => {
  const config = carregar();
  const banco = abrirBanco(config.arquivoBanco, { migrar: true });
  try {
    if (process.argv[2] === 'migrar') return;
    if (!process.stdin.isTTY) throw new Error('Execute em um terminal interativo.');
    if (!config.chaveTotp) throw new Error('Execute npm run chaves antes.');
    const nome = await perguntar('Nome: ');
    const email = await perguntar('E-mail: ');
    const senha = await perguntar('Senha (mínimo 10 caracteres): ', true);
    if (nome.trim().length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) || senha.length < 10 || senha.length > 128) throw new Error('Dados inválidos.');
    if (await perguntar('Repita a senha: ', true) !== senha) throw new Error('As senhas não são iguais.');
    let totp = null;
    const querSegundoFator = config.producao || /^s/i.test(await perguntar('Ativar segundo fator com aplicativo autenticador? (s/n) '));
    if (querSegundoFator) {
      const segredo = randomBytes(20);
      console.log(`\nNo Google Authenticator, Microsoft Authenticator ou similar, adicione uma chave manual:\n  Conta: pedidos-estoque\n  Chave: ${base32(segredo)}\n`);
      if (verificarCodigo(segredo, await perguntar('Digite o código de 6 dígitos: ')) === null) throw new Error('Código incorreto. Nada foi criado.');
      totp = cifrar(segredo, Buffer.from(config.chaveTotp, 'base64'));
    }
    const contas = criarContas(banco, Buffer.from(config.chaveTotp, 'base64'));
    const id = await contas.cadastrar({ nome, email, senha, papel: 'admin', totp, situacao: 'aprovado' });
    if (!id) throw new Error('Este e-mail já está cadastrado.');
    contas.auditar({ usuario: id, acao: 'admin_criado', resultado: 'ok', traceId: 'terminal' });
    console.log('Administrador criado.');
  } finally { banco.close(); }
})().catch(erro => { console.error(erro.message); process.exitCode = 1; });
