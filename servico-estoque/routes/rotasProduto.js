const express = require('express');

// Cada rota declara a própria proteção. Só /healthz e /readyz são públicas, de propósito.
function criarRotas(c, exigir) {
  const router = express.Router();
  router.get('/healthz', (req, res) => res.json({ status: 'vivo' }));
  router.get('/readyz', c.pronto);
  router.get('/produtos', exigir('cliente', 'admin', 'servico'), c.getProdutos);
  router.get('/produtos/publico/:publicId', exigir('cliente', 'admin'), c.getPublico);
  router.get('/produtos/:id', exigir('cliente', 'admin', 'servico'), c.getById);
  router.post('/produtos', exigir('admin'), c.store);
  router.post('/produtos/:id/movimentar', exigir('admin', 'servico'), c.movimentar);
  router.delete('/produtos/:id', exigir('admin'), c.deletaProduto);
  return router;
}
module.exports = { criarRotas };
