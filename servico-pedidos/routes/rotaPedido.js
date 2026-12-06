const express = require('express');

// Posse (dono_id) é resolvida na consulta; aqui ficam autenticação e papel.
function criarRotas(c, exigir) {
  const router = express.Router();
  router.get('/healthz', (req, res) => res.json({ status: 'vivo' }));
  router.get('/readyz', c.pronto);
  router.get('/pedidos', exigir('cliente', 'admin'), c.listar);
  router.get('/pedidos/:id', exigir('cliente', 'admin'), c.getById);
  router.post('/pedidos', exigir('cliente', 'admin'), c.store);
  return router;
}
module.exports = { criarRotas };
