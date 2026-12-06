const path = require('node:path');
require('dotenv').config({ path: path.join(__dirname, '.env'), quiet: true });
const { exigirEnv, exigirTls, registrar } = require('./config/seguranca');
const { abrirBanco } = require('./config/database');
const { criarAppPedidos } = require('./app');

const arquivoBanco = process.env.PEDIDOS_DB || path.join(__dirname, 'dados', 'pedidos.sqlite');

function iniciar() {
  if (process.argv.includes('--migrar')) { abrirBanco(arquivoBanco, { migrar: true }).close(); return; }
  exigirEnv(['CHAVE_PUBLICA_GATEWAY', 'CHAVE_PRIVADA_PEDIDOS']);
  exigirTls();
  const app = criarAppPedidos({
    arquivoBanco, estoqueUrl: process.env.ESTOQUE_API_URL || 'http://127.0.0.1:3000',
    chaveGateway: process.env.CHAVE_PUBLICA_GATEWAY, chavePropria: process.env.CHAVE_PRIVADA_PEDIDOS
  });
  const porta = process.env.PORTA_PEDIDOS || 3001;
  const servidor = app.listen(porta, process.env.HOST || '127.0.0.1', erro => {
    if (erro) { registrar('erro', { servico: 'pedidos', erro }); process.exit(1); }
    console.log(`Pedidos em http://localhost:${porta}`);
  });
  const pararPublicador = process.env.PUBLICAR_EVENTOS === 'false' ? async () => {} :
    require('./services/publicador').iniciarPublicador(app.locals.banco);
  const encerrar = () => servidor.close(async () => {
    await pararPublicador();
    app.locals.banco.close();
  });
  process.once('SIGINT', encerrar);
  process.once('SIGTERM', encerrar);
}

if (require.main === module) {
  try { iniciar(); } catch (erro) { registrar('erro', { servico: 'pedidos', erro }); process.exit(1); }
}
