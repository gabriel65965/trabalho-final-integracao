const express = require('express');
const { criarSeguranca, chavePublica } = require('./config/seguranca');
const { criarController } = require('./controllers/produtoControl');
const { criarRotas } = require('./routes/rotasProduto');

function criarApp({ banco, chaveGateway, chavePedidos }) {
  const app = express();
  app.disable('x-powered-by');
  const seguranca = criarSeguranca('estoque', {
    gateway: { chave: chavePublica(chaveGateway), papeis: ['cliente', 'admin'] },
    pedidos: { chave: chavePublica(chavePedidos), papeis: ['servico'] }
  });
  app.use(seguranca.entrada(express));
  app.use(criarRotas(criarController(banco), seguranca.exigir));
  seguranca.final(app);
  return app;
}
module.exports = { criarApp };
