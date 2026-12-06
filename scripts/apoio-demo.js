// Sobe os serviços em portas livres, com chaves, contas e bancos locais temporários.
const { generateKeyPairSync, randomBytes, randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: esperar } = require('node:timers/promises');
const { writeFileSync, mkdirSync, mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');

const raiz = path.resolve(__dirname, '..');
const par = () => {
  const k = generateKeyPairSync('ed25519');
  return [k.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'), k.publicKey.export({ format: 'der', type: 'spki' }).toString('base64')];
};
async function portaLivre() {
  const s = net.createServer(); s.listen(0, '127.0.0.1'); await once(s, 'listening');
  const porta = s.address().port; await new Promise(r => s.close(r)); return porta;
}
async function aguardar(descricao, verificar) {
  const limite = Date.now() + 30000;
  while (Date.now() < limite) { if (await verificar()) return; await esperar(300); }
  throw new Error(`Tempo esgotado ao aguardar ${descricao}.`);
}

async function criarAmbiente({ eventos }) {
  const ambienteOriginal = { ...process.env };
  const pasta = mkdtempSync(path.join(tmpdir(), 'demo-'));
  const [pe, pp, pm, pg] = [await portaLivre(), await portaLivre(), await portaLivre(), await portaLivre()];
  const url = p => `http://127.0.0.1:${p}`;
  const [gwPrivada, gwPublica] = par(); const [pedPrivada, pedPublica] = par();
  const chaveTotp = randomBytes(32).toString('base64'); const bancoGateway = path.join(pasta, 'identidade.sqlite');
  const senha = randomBytes(18).toString('base64url');
  const publicar = String(Boolean(eventos));
  const servicos = {
    estoque: ['servico-estoque', pe, { PORTA: pe, CHAVE_PUBLICA_GATEWAY: gwPublica, CHAVE_PUBLICA_PEDIDOS: pedPublica, PUBLICAR_EVENTOS: publicar }],
    pedidos: ['servico-pedidos', pp, { PORTA_PEDIDOS: pp, CHAVE_PUBLICA_GATEWAY: gwPublica, CHAVE_PRIVADA_PEDIDOS: pedPrivada, ESTOQUE_API_URL: url(pe), PEDIDOS_DB: path.join(pasta, 'pedidos.sqlite'), PUBLICAR_EVENTOS: publicar }],
    monitor: ['servico-monitor', pm, { PORTA_MONITOR: pm, CHAVE_PUBLICA_GATEWAY: gwPublica, MONITOR_DB: path.join(pasta, 'monitor.sqlite') }],
    gateway: ['front', pg, { PORTA_FRONT: pg, ORIGEM_PUBLICA: url(pg), CHAVE_PRIVADA_GATEWAY: gwPrivada, CHAVE_TOTP: chaveTotp, GATEWAY_DB: bancoGateway, ESTOQUE_API_URL: url(pe), PEDIDOS_API_URL: url(pp), MONITOR_API_URL: url(pm) }]
  };
  const filhos = {};
  async function ligar(nome) {
    const [servico, porta, env] = servicos[nome];
    const filho = spawn(process.execPath, [nome === 'gateway' ? 'server.js' : 'index.js'], { cwd: path.join(raiz, servico), env: { ...ambienteOriginal, ...env }, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let erro = ''; filho.stderr.on('data', d => { erro = (erro + d).slice(-400); });
    filhos[nome] = filho;
    await aguardar(`${nome} iniciar`, () => {
      if (filho.exitCode !== null) throw new Error(`${nome} encerrou: ${erro.trim()}`);
      return fetch(url(porta) + '/healthz', { signal: AbortSignal.timeout(500) }).then(r => r.ok).catch(() => false);
    });
  }
  async function desligar(nome) {
    const f = filhos[nome];
    if (!f || f.exitCode !== null || f.signalCode !== null) return;
    const fim = once(f, 'exit'); f.kill(); await fim;
  }
  function req(caminho, { corpo, cookie, chave, origem = url(pg) } = {}) {
    return new Promise((resolve, reject) => {
      const dados = corpo && JSON.stringify(corpo);
      const r = http.request(url(pg) + caminho, { method: dados ? 'POST' : 'GET', timeout: 45000, headers: {
        ...(origem && { Origin: origem }), ...(dados && { 'Content-Type': 'application/json' }), ...(cookie && { Cookie: cookie }), ...(chave && { 'Idempotency-Key': chave })
      } }, res => { let t = ''; res.on('data', d => { t += d; }); res.on('end', () => resolve({ status: res.statusCode, dados: t ? JSON.parse(t) : null, cookie: res.headers['set-cookie']?.[0].split(';')[0] })); });
      r.on('timeout', () => r.destroy(new Error('Tempo esgotado'))); r.on('error', reject); r.end(dados);
    });
  }
  async function conta(nome, admin) {
    const email = `${nome}-${randomUUID()}@demo.example`;
    {
      const { abrirBanco } = require('../front/lib/banco'); const { criarContas } = require('../front/lib/contas');
      const b = abrirBanco(bancoGateway);
      try { await criarContas(b, Buffer.from(chaveTotp, 'base64')).cadastrar({ nome, email, senha, papel: admin ? 'admin' : 'cliente', situacao: 'aprovado' }); } finally { b.close(); }
    }
    const r = await req('/api/login', { corpo: { email, senha } });
    if (r.status !== 200) throw new Error('Não foi possível entrar com a conta de demonstração.');
    return r.cookie;
  }
  const relatorio = { data: new Date().toISOString(), verificacoes: [] };
  return {
    ligar, desligar, req, conta, relatorio, aguardar, pasta,
    registrar(nome, detalhes) { relatorio.verificacoes.push({ nome, resultado: 'OK', ...detalhes }); console.log(`OK - ${nome}: ${JSON.stringify(detalhes)}`); },
    async concluir(arquivo, erro) {
      relatorio.resultado = erro ? 'FALHOU' : 'APROVADO';
      if (erro) { relatorio.erro = erro.message || String(erro.code || erro); console.error(relatorio.erro); process.exitCode = 1; }
      for (const n of Object.keys(filhos)) await desligar(n);
      rmSync(pasta, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      const destino = process.env.EVIDENCIAS_DIR || path.join(raiz, 'evidencias');
      mkdirSync(destino, { recursive: true });
      writeFileSync(path.join(destino, arquivo), JSON.stringify(relatorio, null, 2) + '\n');
    }
  };
}

module.exports = { criarAmbiente, raiz };
