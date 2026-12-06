const express = require('express');
const { criarSeguranca, chavePublica, paginar, uuid, Problema } = require('./config/seguranca');

function criarApp(monitor, estado, chaveGateway) {
  const app = express();
  app.disable('x-powered-by');
  const seguranca = criarSeguranca('monitor', { gateway: { chave: chavePublica(chaveGateway), papeis: ['cliente', 'admin'] } });
  const usuario = seguranca.exigir('cliente', 'admin');
  app.use(seguranca.entrada(express));
  app.get('/healthz', (req, res) => res.json({ status: 'vivo' }));
  app.get('/readyz', (req, res) => {
    if (!estado.conectado) throw new Problema(503, 'Serviço ainda não está pronto.');
    res.json({ status: 'pronto' });
  });
  app.get('/resumo', usuario, (req, res) => res.json({
    rabbitmq: estado.conectado ? 'conectado' : 'desconectado', resumo: monitor.resumo(req.identidade)
  }));
  app.get('/pedidos', usuario, (req, res) => res.json(monitor.listar(req.identidade, paginar(req.query))));
  app.get('/pedidos/:id', usuario, (req, res) => {
    const pedido = uuid.test(req.params.id) && monitor.buscar(req.params.id, req.identidade);
    if (!pedido) throw new Problema(404, 'Nenhum registro corresponde ao identificador informado.');
    res.json(pedido);
  });
  seguranca.final(app);
  return app;
}
module.exports = { criarApp };
