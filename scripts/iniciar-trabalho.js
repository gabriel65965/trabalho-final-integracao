const { spawn } = require('node:child_process');
const { existsSync, readFileSync } = require('node:fs');
const path = require('node:path');
const { parseEnv } = require('node:util');

const raiz = path.resolve(__dirname, '..');
const somenteRest = process.argv.includes('--rest');
const filhos = [];
let encerrando = false;

function encerrar(codigo = 0) {
  if (encerrando) return;
  encerrando = true;
  for (const filho of filhos) filho.kill();
  process.exitCode = codigo;
}

const exigidas = { 'servico-estoque': ['SUPABASE_URL', 'CHAVE_PUBLICA_GATEWAY'], 'servico-pedidos': ['CHAVE_PRIVADA_PEDIDOS'], 'servico-monitor': ['CHAVE_PUBLICA_GATEWAY'], front: ['CHAVE_PRIVADA_GATEWAY'] };
for (const [servico, nomes] of Object.entries(exigidas)) {
  const arquivo = path.join(raiz, servico, '.env');
  const env = { ...(existsSync(arquivo) ? parseEnv(readFileSync(arquivo, 'utf8')) : {}), ...process.env };
  const falta = nomes.filter(n => !env[n]);
  if (falta.length) {
    console.error(`${servico}/.env sem ${falta.join(', ')}. Execute npm run chaves e confira as chaves do Supabase.`);
    process.exit(1);
  }
}

// Cada serviço roda na própria pasta, com o próprio .env e as próprias dependências.
const programas = [['servico-estoque', 'index.js'], ['servico-pedidos', 'index.js'], ['front', 'server.js']];
if (!somenteRest) programas.push(
  ['servico-monitor', 'index.js'],
  ['servico-estoque', 'workers/auditoria.js'],
  ['servico-estoque', 'workers/compras.js'],
  ['servico-estoque', 'workers/vitrine.js']
);
for (const [servico, arquivo] of programas) {
  const filho = spawn(process.execPath, [arquivo], {
    cwd: path.join(raiz, servico), stdio: 'inherit', windowsHide: true,
    env: { ...process.env, ...(somenteRest ? { PUBLICAR_EVENTOS: 'false' } : {}) }
  });
  filhos.push(filho);
  filho.on('error', () => { console.error(`Não foi possível iniciar ${servico}/${arquivo}.`); encerrar(1); });
  filho.on('exit', codigo => {
    if (!encerrando) { console.error(`${servico}/${arquivo} encerrou.`); encerrar(codigo || 0); }
  });
}
process.once('SIGINT', () => encerrar());
process.once('SIGTERM', () => encerrar());
console.log(`Abra http://localhost:3003 no navegador.${somenteRest ? ' Modo somente REST, sem RabbitMQ.' : ''} Ctrl+C encerra tudo.`);
