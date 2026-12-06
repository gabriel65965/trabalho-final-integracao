// Gera as chaves que faltam e as grava nos .env. Nunca mostra nem substitui valores existentes.
const { generateKeyPairSync, createPublicKey, createPrivateKey, randomBytes } = require('node:crypto');
const { existsSync, readFileSync, writeFileSync, copyFileSync } = require('node:fs');
const path = require('node:path');
const { parseEnv } = require('node:util');

const raiz = process.env.RAIZ_CHAVES || path.resolve(__dirname, '..');
const arquivo = s => path.join(raiz, s, '.env');
const ler = s => parseEnv(readFileSync(arquivo(s), 'utf8'));
function gravar(servico, nome, valor) {
  const atual = ler(servico)[nome];
  if (atual === valor) return;
  if (atual) throw new Error(`${servico}/.env já tem ${nome} com outro valor. Apague essa linha para gerar de novo.`);
  let texto = readFileSync(arquivo(servico), 'utf8').replace(new RegExp(`^${nome}=[ \\t]*\\r?\\n?`, 'm'), '');
  if (texto && !texto.endsWith('\n')) texto += '\n';
  writeFileSync(arquivo(servico), `${texto}${nome}=${valor}\n`, { mode: 0o600 });
  console.log(`${servico}/.env: ${nome} gravada`);
}
function privada(servico, nome) {
  const atual = ler(servico)[nome];
  if (atual) return atual;
  const nova = generateKeyPairSync('ed25519').privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
  gravar(servico, nome, nova);
  return nova;
}
const publica = p => createPublicKey(createPrivateKey({ key: Buffer.from(p, 'base64'), format: 'der', type: 'pkcs8' })).export({ format: 'der', type: 'spki' }).toString('base64');

for (const s of ['front', 'servico-estoque', 'servico-pedidos', 'servico-monitor']) {
  if (!existsSync(arquivo(s))) copyFileSync(path.join(raiz, s, '.env.example'), arquivo(s));
}
const gateway = publica(privada('front', 'CHAVE_PRIVADA_GATEWAY'));
const pedidos = publica(privada('servico-pedidos', 'CHAVE_PRIVADA_PEDIDOS'));
for (const s of ['servico-estoque', 'servico-pedidos', 'servico-monitor']) gravar(s, 'CHAVE_PUBLICA_GATEWAY', gateway);
gravar('servico-estoque', 'CHAVE_PUBLICA_PEDIDOS', pedidos);
if (!ler('front').CHAVE_TOTP) gravar('front', 'CHAVE_TOTP', randomBytes(32).toString('base64'));
console.log('Chaves prontas.');
