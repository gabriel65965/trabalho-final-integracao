const express = require('express');
const fornecedorController = require('../controllers/controllerFornecedores');
const autenticar = require('../middlewares/autenticar');

const router = express.Router();
router.use('/fornecedores', autenticar);

router.get('/fornecedores', fornecedorController.getFornecedores);
router.post('/fornecedores', fornecedorController.store);
router.get('/fornecedores/:id', fornecedorController.getById);

module.exports = router;
