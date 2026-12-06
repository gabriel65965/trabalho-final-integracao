const { carregar } = require('./lib/config');
const { criarGateway } = require('./lib/app');
const { registrar } = require('./config/seguranca');

try {
  const config = carregar();
  const { servidor, banco } = criarGateway(config);
  servidor.on('error', erro => { registrar('erro', { servico: 'gateway', erro }); process.exit(1); });
  servidor.listen(config.porta, process.env.HOST || '127.0.0.1', () => console.log(`Tela em ${config.origens[0]}`));
  const encerrar = () => servidor.close(() => banco.close());
  process.once('SIGINT', encerrar);
  process.once('SIGTERM', encerrar);
} catch (erro) {
  registrar('erro', { servico: 'gateway', erro });
  process.exit(1);
}
