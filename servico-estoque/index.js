const path = require('node:path');
require('dotenv').config({ path: path.join(__dirname, '.env'), quiet: true });
const { exigirEnv, exigirTls, registrar } = require('./config/seguranca');

async function iniciar() {
  exigirEnv(['SUPABASE_URL', 'SUPABASE_KEY', 'CHAVE_PUBLICA_GATEWAY', 'CHAVE_PUBLICA_PEDIDOS']);
  exigirTls();
  const banco = require('./config/database');
  const { data, error } = await banco.from('migracoes_estoque').select('versao').eq('versao', 2).maybeSingle();
  if (data === null && (!error || ['42P01', 'PGRST205'].includes(error.code))) {
    throw new Error('Migration pendente: execute servico-estoque/sql/02-seguranca.sql no SQL Editor do Supabase.');
  }
  if (error) registrar('erro', { servico: 'estoque', estado: 'banco_indisponivel_no_inicio', erro: error.message });
  const { criarApp } = require('./app');
  const app = criarApp({ banco, chaveGateway: process.env.CHAVE_PUBLICA_GATEWAY, chavePedidos: process.env.CHAVE_PUBLICA_PEDIDOS });
  const porta = process.env.PORTA || 3000;
  const servidor = app.listen(porta, process.env.HOST || '127.0.0.1', erro => {
    if (erro) { registrar('erro', { servico: 'estoque', erro }); process.exit(1); }
    console.log(`Estoque em http://localhost:${porta}`);
  });
  const pararPublicador = process.env.PUBLICAR_EVENTOS === 'false' ? async () => {} : require('./services/publicador').iniciarPublicador();
  const encerrar = () => servidor.close(pararPublicador);
  process.once('SIGINT', encerrar);
  process.once('SIGTERM', encerrar);
}

if (require.main === module) iniciar().catch(erro => { registrar('erro', { servico: 'estoque', erro }); process.exit(1); });
