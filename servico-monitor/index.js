const path = require('node:path');
require('dotenv').config({ path: path.join(__dirname, '.env'), quiet: true });
const { exigirEnv, exigirTls, registrar } = require('./config/seguranca');
const { criarMonitor } = require('./services/banco');
const { iniciarConsumidor } = require('./services/consumidor');
const { criarApp } = require('./app');

const arquivo = process.env.MONITOR_DB || path.join(__dirname, 'dados', 'monitor.sqlite');

function iniciar() {
  if (process.argv.includes('--migrar')) { criarMonitor(arquivo, 0, { migrar: true }).fechar(); return; }
  exigirEnv(['CHAVE_PUBLICA_GATEWAY']);
  exigirTls();
  const monitor = criarMonitor(arquivo, Number(process.env.TOLERANCIA_SEGUNDOS || 30) * 1000);
  const consumidor = iniciarConsumidor(monitor);
  const porta = process.env.PORTA_MONITOR || 3002;
  const servidor = criarApp(monitor, consumidor.estado, process.env.CHAVE_PUBLICA_GATEWAY).listen(porta, process.env.HOST || '127.0.0.1', erro => {
    if (erro) { registrar('erro', { servico: 'monitor', erro }); process.exit(1); }
    console.log(`Monitor em http://localhost:${porta}`);
  });
  const encerrar = async () => {
    await new Promise(resolve => servidor.close(resolve));
    await consumidor.parar();
    monitor.fechar();
  };
  process.once('SIGINT', encerrar);
  process.once('SIGTERM', encerrar);
}

if (require.main === module) {
  try { iniciar(); } catch (erro) { registrar('erro', { servico: 'monitor', erro }); process.exit(1); }
}
