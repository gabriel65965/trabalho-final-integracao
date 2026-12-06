const express = require('express');
const controller = require('../controllers/controllerUsuarios');

const router = express.Router();
router.post('/usuarios/cadastro', controller.cadastro);
router.post('/usuarios/login', controller.login);

module.exports = router;
