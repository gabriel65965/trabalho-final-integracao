const express = require('express');
const { criarSeguranca, chavePublica, chavePrivada } = require('./config/seguranca');
const { abrirBanco } = require('./config/database');
const { criarRepositorio } = require('./services/repositorio');
const { criarCliente } = require('./services/estoqueClient');
const { criarController } = require('./controllers/controllerPedidos');
const { criarRotas } = require('./routes/rotaPedido');

function criarAppPedidos({ estoqueUrl, arquivoBanco, chaveGateway, chavePropria, timeoutMs }) {
  const app = express();
  app.disable('x-powered-by');
  const seguranca = criarSeguranca('pedidos', { gateway: { chave: chavePublica(chaveGateway), papeis: ['cliente', 'admin'] } });
  const cliente = criarCliente(estoqueUrl, chavePrivada(chavePropria), timeoutMs);
  const banco = abrirBanco(arquivoBanco);
  app.locals.banco = banco;
  app.use(seguranca.entrada(express));
  app.use(criarRotas(criarController(criarRepositorio(banco), cliente), seguranca.exigir));
  seguranca.final(app);
  return app;
}
module.exports = { criarAppPedidos };
