const { createHmac, createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } = require('node:crypto');

const alfabeto = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32(dados) {
  let bits = ''; for (const b of dados) bits += b.toString(2).padStart(8, '0');
  return bits.match(/.{1,5}/g).map(g => alfabeto[parseInt(g.padEnd(5, '0'), 2)]).join('');
}
function gerarCodigo(segredo, passo) {
  const contador = Buffer.alloc(8); contador.writeBigUInt64BE(BigInt(passo));
  const h = createHmac('sha1', segredo).update(contador).digest();
  const n = h.readUInt32BE(h[19] & 15) & 0x7fffffff;
  return String(n % 1000000).padStart(6, '0');
}
// Devolve o passo aceito (para impedir reuso) ou null.
function verificarCodigo(segredo, codigo, agora = Date.now()) {
  if (!/^\d{6}$/.test(codigo || '')) return null;
  const atual = Math.floor(agora / 30000);
  for (const passo of [atual, atual - 1, atual + 1]) {
    if (timingSafeEqual(Buffer.from(gerarCodigo(segredo, passo)), Buffer.from(codigo))) return passo;
  }
  return null;
}
function cifrar(segredo, chave) {
  const iv = randomBytes(12); const c = createCipheriv('aes-256-gcm', chave, iv);
  const dados = Buffer.concat([c.update(segredo), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), dados]).toString('base64');
}
function decifrar(texto, chave) {
  const b = Buffer.from(texto, 'base64');
  const d = createDecipheriv('aes-256-gcm', chave, b.subarray(0, 12), { authTagLength: 16 }); d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]);
}

module.exports = { base32, gerarCodigo, verificarCodigo, cifrar, decifrar };
