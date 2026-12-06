const path = require('node:path');
const { existsSync } = require('node:fs');

function carregar() {
  const env = path.join(__dirname, '..', '.env');
  if (existsSync(env)) process.loadEnvFile(env);
  const porta = Number(process.env.PORTA_FRONT || 3003);
  const producao = process.env.NODE_ENV === 'production';
  const principal = process.env.ORIGEM_PUBLICA || `http://localhost:${porta}`;
  return {
    porta, producao, arquivoBanco: process.env.GATEWAY_DB || path.join(__dirname, '..', 'dados', 'identidade.sqlite'),
    origens: producao ? [principal] : [principal, `http://127.0.0.1:${porta}`],
    chavePrivada: process.env.CHAVE_PRIVADA_GATEWAY, chaveTotp: process.env.CHAVE_TOTP,
    proxies: (process.env.PROXIES_CONFIAVEIS || '').split(',').map(s => s.trim()).filter(Boolean),
    destinos: {
      estoque: process.env.ESTOQUE_API_URL || 'http://127.0.0.1:3000',
      pedidos: process.env.PEDIDOS_API_URL || 'http://127.0.0.1:3001',
      monitor: process.env.MONITOR_API_URL || 'http://127.0.0.1:3002'
    }
  };
}
module.exports = { carregar };
