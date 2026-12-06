const http = require('node:http');
const { readFileSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { Problema, montarProblema, registrar, sanitizar, chavePrivada, uuid } = require('../config/seguranca');
const { abrirBanco } = require('./banco');
const { criarContas } = require('./contas');
const { criarServicos } = require('./servicos');
const { criarLimite, criarAtraso } = require('./limites');
const { criarRotas } = require('./rotas');

const publicos = {
  '/': ['index.html', 'text/html'], '/login': ['login.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'],
  '/login.js': ['login.js', 'text/javascript'], '/api.js': ['api.js', 'text/javascript'], '/style.css': ['style.css', 'text/css']
};

function validarConfig(c) {
  for (const nome of ['chavePrivada', 'chaveTotp', 'origens', 'destinos']) if (!c[nome]) throw new Error(`Configuração obrigatória ausente no gateway: ${nome}. Execute npm run chaves.`);
  if (Buffer.from(c.chaveTotp, 'base64').length !== 32) throw new Error('CHAVE_TOTP deve ter 32 bytes.');
  if (c.producao && !c.origens.every(o => o.startsWith('https://'))) throw new Error('Em produção, ORIGEM_PUBLICA deve usar https.');
}

function criarGateway(config) {
  validarConfig(config);
  const { producao = false, origens, agora = Date.now } = config;
  const banco = abrirBanco(config.arquivoBanco);
  const contas = criarContas(banco, Buffer.from(config.chaveTotp, 'base64'), { producao, agora });
  const limites = {
    geral: criarLimite(config.limiteGeral ?? 600, 60000, agora),
    autenticacao: criarLimite(config.limiteLogin ?? 20, 900000, agora),
    cadastro: criarLimite(config.limiteCadastro ?? 10, 3600000, agora)
  };
  const rotas = criarRotas({
    contas, limites, atraso: criarAtraso({ agora }), dormir: config.dormir,
    chamar: criarServicos(config.destinos, chavePrivada(config.chavePrivada))
  });
  const hosts = origens.map(o => new URL(o).host);
  const nomeCookie = producao ? '__Host-sessao' : 'sessao';

  function ipDe(req) {
    const direto = req.socket.remoteAddress.replace(/^::ffff:/, '');
    const confiaveis = config.proxies || [];
    if (!confiaveis.includes(direto)) return direto;
    // Da direita para a esquerda: o primeiro que não é proxy nosso é o cliente.
    return String(req.headers['x-forwarded-for'] || '').split(',').map(s => s.trim()).reverse().find(ip => ip && !confiaveis.includes(ip)) || direto;
  }
  function cabecalhos(res, traceId) {
    res.setHeader('X-Request-Id', traceId);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
    res.setHeader('Cache-Control', 'no-store');
    if (producao) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  async function lerCorpo(req) {
    if (!/^application\/json\s*(;|$)/i.test(req.headers['content-type'] || '')) throw new Problema(415, 'Envie application/json.');
    const partes = []; let total = 0;
    for await (const parte of req) {
      total += parte.length;
      if (total > 10240) throw new Problema(413, 'O corpo excede o limite permitido.');
      partes.push(parte);
    }
    try { return JSON.parse(Buffer.concat(partes).toString('utf8')); } catch { throw new Problema(400, 'O corpo deve ser um JSON válido.'); }
  }

  async function tratar(req, res, caminho, traceId) {
    if (!hosts.includes(req.headers.host)) throw new Problema(400, 'Requisição inválida.');
    const ip = ipDe(req);
    const espera = limites.geral(ip);
    if (espera) throw new Problema(429, 'Muitas requisições. Aguarde e tente novamente.', { retryAfter: espera });
    if (req.method === 'GET' && Object.hasOwn(publicos, caminho)) {
      const [nome, tipo] = publicos[caminho];
      res.writeHead(200, { 'Content-Type': `${tipo}; charset=utf-8` });
      return res.end(readFileSync(path.join(__dirname, '..', 'public', nome)));
    }
    // CSRF: toda escrita precisa vir de uma origem da lista, além do SameSite=Strict.
    if (!['GET', 'HEAD'].includes(req.method) && !origens.includes(req.headers.origin)) throw new Problema(403, 'Origem não permitida.');
    const cookies = new Map(String(req.headers.cookie || '').split(';').map(c => { const i = c.indexOf('='); return [c.slice(0, i).trim(), c.slice(i + 1).trim()]; }));
    const token = cookies.get(nomeCookie);
    let params = null;
    const rota = rotas.find(r => r.metodo === req.method && (params = r.caminho.exec(caminho)));
    let usuario = null;
    // Fail-closed: até rota inexistente exige sessão antes de responder 404.
    if (!rota || rota.papeis !== 'publica') {
      usuario = contas.sessao(token, rota?.passiva);
      if (!usuario) throw new Problema(401, 'Entre na sua conta para continuar.');
      if (!rota) throw new Problema(404, 'Nenhum registro corresponde ao identificador informado.');
      if (!rota.papeis.includes(usuario.papel)) {
        contas.auditar({ usuario: usuario.id, acao: 'acesso_negado', alvo: caminho.slice(0, 120), resultado: 'recusado:403', traceId });
        throw new Problema(403, 'Seu papel não permite esta operação.');
      }
    }
    const ctx = {
      req, usuario, token, ip, traceId, status: 200, params: params.slice(1),
      query: Object.fromEntries(new URL(req.url, 'http://interno').searchParams),
      gravarSessao(valor) {
        const idade = valor ? contas.MAXIMA_MS / 1000 : 0;
        res.setHeader('Set-Cookie', `${nomeCookie}=${valor || ''}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${idade}${producao ? '; Secure' : ''}`);
      }
    };
    if (req.method === 'POST') ctx.corpo = await lerCorpo(req);
    const dados = await rota.executar(ctx);
    if (ctx.status === 204) { res.writeHead(204); return res.end(); }
    res.writeHead(ctx.status, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify(dados));
  }

  const servidor = http.createServer({ requestTimeout: 15000, headersTimeout: 10000, maxHeaderSize: 8192 }, async (req, res) => {
    const recebido = req.headers['x-request-id'];
    const traceId = uuid.test(recebido) ? recebido : randomUUID();
    const caminho = req.url.split('?')[0];
    cabecalhos(res, traceId);
    try {
      await tratar(req, res, caminho, traceId);
    } catch (erro) {
      const conhecido = erro instanceof Problema;
      if (!conhecido) registrar('erro', { servico: 'gateway', traceId, erro: sanitizar(erro), stack: String(erro.stack).split('\n').slice(1, 6).map(sanitizar) });
      if (res.headersSent) return res.destroy();
      const status = conhecido ? erro.status : 500;
      const problema = montarProblema(status, conhecido ? erro.message : 'Não foi possível concluir a operação.', caminho.slice(0, 200), traceId, conhecido ? erro.extensoes : {});
      if (status === 429) { problema.title = 'Muitas requisições'; problema.type = problema.type.replace('erro-interno', 'limite-atingido'); res.setHeader('Retry-After', erro.extensoes.retryAfter); }
      // Corpo recusado no meio do envio: fecha a conexão em vez de continuar lendo.
      if (status === 413) res.setHeader('Connection', 'close');
      res.writeHead(status, { 'Content-Type': 'application/problem+json' });
      res.end(JSON.stringify(problema));
    }
  });
  return { servidor, contas, banco };
}

module.exports = { criarGateway };
