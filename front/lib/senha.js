const { argon2, randomBytes, timingSafeEqual } = require('node:crypto');
const { Problema } = require('../config/seguranca');

const custo = { memory: 19456, passes: 2, parallelism: 1, tagLength: 32 };
let ativos = 0;
const fila = [];

// Cada cálculo usa 19 MB. O teto impede que muitos logins juntos esgotem a memória.
async function derivar(senha, nonce) {
  if (ativos >= 4) {
    if (fila.length >= 50) throw new Problema(503, 'Muitas autenticações em andamento. Tente novamente.');
    await new Promise(resolve => fila.push(resolve));
  } else ativos++;
  try {
    return await new Promise((resolve, reject) => argon2('argon2id', { message: senha, nonce, ...custo }, (e, r) => (e ? reject(e) : resolve(r))));
  } finally {
    const proximo = fila.shift();
    if (proximo) proximo(); else ativos--;
  }
}
async function gerarHash(senha) {
  const sal = randomBytes(16);
  return `argon2id$${sal.toString('base64')}$${(await derivar(senha, sal)).toString('base64')}`;
}
// Conta inexistente faz o mesmo trabalho, para o tempo não revelar quem tem cadastro.
const falso = `argon2id$${randomBytes(16).toString('base64')}$${randomBytes(32).toString('base64')}`;
async function conferir(senha, hash) {
  const [, sal, esperado] = (hash || falso).split('$');
  const igual = timingSafeEqual(await derivar(senha, Buffer.from(sal, 'base64')), Buffer.from(esperado, 'base64'));
  return igual && Boolean(hash);
}

module.exports = { gerarHash, conferir };
