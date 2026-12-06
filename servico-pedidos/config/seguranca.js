// Cópia idêntica nos três serviços (a esteira confere): eles não importam código uns dos outros.
const { createPublicKey, createPrivateKey, randomUUID, sign, verify } = require('node:crypto');

const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

class Problema extends Error {
  constructor(status, detail, extensoes = {}) { super(detail); this.status = status; this.extensoes = extensoes; }
}

const titulos = {
  400: ['requisicao-invalida', 'Requisição inválida'], 401: ['nao-autenticado', 'Autenticação necessária'],
  403: ['sem-permissao', 'Sem permissão'], 404: ['nao-encontrado', 'Recurso não encontrado'],
  409: ['conflito', 'Conflito'], 413: ['corpo-grande', 'Corpo muito grande'], 415: ['tipo-invalido', 'Tipo de conteúdo inválido'],
  500: ['erro-interno', 'Erro interno'], 503: ['indisponivel', 'Serviço indisponível']
};

function montarProblema(status, detail, instance, traceId, extensoes = {}) {
  const [tipo, title] = titulos[status] || titulos[500];
  return { ...extensoes, type: `https://pedidos-estoque.example/problems/${tipo}`, title, status, detail, instance, traceId, timestamp: new Date().toISOString() };
}

function sanitizar(valor) {
  return String(valor?.message ?? valor).split(/\r?\n/)[0]
    .replace(/\b(amqps?|https?|postgres(?:ql)?):\/\/[^\s/@]+@/gi, '$1://[oculto]@')
    .replace(/\b(sb_secret_|eyJ)[\w.-]+/g, '[oculto]').slice(0, 300);
}
const sensivel = /^(password|senha|senhaAtual|senhaNova|secret|segredo|token|codigo|authorization|cookie|set-cookie|cpf|email|.*(_KEY|_URL)|chave.*)$/i;
function redigir(valor) {
  if (valor instanceof Error || typeof valor === 'string') return sanitizar(valor);
  if (Array.isArray(valor)) return valor.map(redigir);
  if (valor && typeof valor === 'object') {
    return Object.fromEntries(Object.entries(valor).map(([c, v]) => [c, sensivel.test(c) ? '[oculto]' : redigir(v)]));
  }
  return valor;
}
function registrar(nivel, dados) { console[nivel === 'erro' ? 'error' : 'log'](JSON.stringify({ nivel, ...redigir(dados) })); }

function exigirEnv(nomes, ambiente = process.env) {
  const faltando = nomes.filter(n => !ambiente[n]);
  if (faltando.length) throw new Error(`Configuração obrigatória ausente: ${faltando.join(', ')}. Execute npm run chaves na raiz e confira o .env.`);
}
function exigirTls(ambiente = process.env) {
  if (ambiente.NODE_ENV !== 'production') return;
  if (ambiente.PUBLICAR_EVENTOS !== 'false' && !/^amqps:/.test(ambiente.RABBITMQ_URL || '')) throw new Error('Em produção, RABBITMQ_URL deve usar amqps.');
  if (ambiente.SUPABASE_URL && !/^https:/.test(ambiente.SUPABASE_URL)) throw new Error('Em produção, SUPABASE_URL deve usar https.');
  if (ambiente.NODE_TLS_REJECT_UNAUTHORIZED === '0') throw new Error('A verificação de certificados TLS não pode ser desligada.');
}

const chavePublica = texto => createPublicKey({ key: Buffer.from(texto, 'base64'), format: 'der', type: 'spki' });
const chavePrivada = texto => createPrivateKey({ key: Buffer.from(texto, 'base64'), format: 'der', type: 'pkcs8' });

function emitirToken(chave, { iss, aud, sub, papel }, agora = Date.now()) {
  const corpo = Buffer.from(JSON.stringify({ iss, aud, sub, papel, exp: agora + 30000, jti: randomUUID() })).toString('base64url');
  return `${corpo}.${sign(null, Buffer.from(corpo), chave).toString('base64url')}`;
}

// emissores: { nome: { chave, papeis } }. O papel precisa ser permitido para quem assinou.
function verificarToken(token, servico, emissores, agora = Date.now()) {
  try {
    const [corpo, assinatura, sobra] = token.split('.');
    if (!corpo || !assinatura || sobra !== undefined) return null;
    const dados = JSON.parse(Buffer.from(corpo, 'base64url'));
    if (!Object.hasOwn(emissores, dados.iss)) return null;
    const emissor = emissores[dados.iss];
    if (!verify(null, Buffer.from(corpo), emissor.chave, Buffer.from(assinatura, 'base64url'))) return null;
    if (dados.aud !== servico || !Number.isSafeInteger(dados.exp) || dados.exp <= agora || dados.exp > agora + 60000) return null;
    if (!emissor.papeis.includes(dados.papel)) return null;
    if (dados.papel === 'servico' ? dados.sub !== dados.iss : !uuid.test(dados.sub)) return null;
    return { id: dados.sub, papel: dados.papel };
  } catch {
    // Token malformado é entrada hostil esperada: equivale a não autenticado.
    return null;
  }
}

function profundidade(valor, nivel = 0) {
  if (nivel > 5) return nivel;
  if (!valor || typeof valor !== 'object') return nivel;
  return Math.max(nivel, ...Object.values(valor).map(v => profundidade(v, nivel + 1)));
}

// esquema: { campo: { valido, motivo, opcional } }. Campo não declarado é rejeitado.
function validar(dados, esquema) {
  if (!dados || typeof dados !== 'object' || Array.isArray(dados)) throw new Problema(400, 'O corpo deve ser um objeto JSON.');
  const invalidParams = Object.keys(dados).filter(c => !Object.hasOwn(esquema, c)).map(name => ({ name: name.slice(0, 60), reason: 'Campo não permitido' }));
  const saida = {};
  for (const [name, regra] of Object.entries(esquema)) {
    if (dados[name] === undefined && regra.opcional) continue;
    if (!regra.valido(dados[name])) invalidParams.push({ name, reason: regra.motivo });
    else saida[name] = dados[name];
  }
  if (invalidParams.length) throw new Problema(400, 'Há campos inválidos.', { invalidParams });
  return saida;
}

function paginar(query) {
  const numero = (nome, padrao, teto) => {
    if (query[nome] === undefined) return padrao;
    const n = Number(query[nome]);
    if (!/^\d{1,6}$/.test(query[nome]) || n < 1 || n > teto) {
      throw new Problema(400, 'Paginação inválida.', { invalidParams: [{ name: nome, reason: `Inteiro de 1 a ${teto}` }] });
    }
    return n;
  };
  const limit = numero('limit', 50, 100);
  return { limit, offset: (numero('page', 1, 100000) - 1) * limit };
}

function criarSeguranca(servico, emissores) {
  return {
    entrada(express) {
      return [(req, res, next) => {
        const recebido = req.headers['x-request-id'];
        req.traceId = uuid.test(recebido) ? recebido : randomUUID();
        res.set({
          'X-Request-Id': req.traceId, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY',
          'Referrer-Policy': 'strict-origin-when-cross-origin', 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'"
        });
        next();
      }, express.json({ limit: '10kb' }), (req, res, next) => {
        if (['POST', 'PUT', 'PATCH'].includes(req.method) && !req.is('application/json')) throw new Problema(415, 'Envie application/json.');
        if (profundidade(req.body) > 5) throw new Problema(400, 'O JSON tem níveis demais.');
        next();
      }];
    },
    exigir(...papeis) {
      return (req, res, next) => {
        const token = /^Bearer ([\w-]+\.[\w-]+)$/.exec(req.headers.authorization || '');
        const identidade = token && verificarToken(token[1], servico, emissores);
        if (!identidade) throw new Problema(401, 'Credencial ausente ou inválida.');
        if (!papeis.includes(identidade.papel)) throw new Problema(403, 'Seu papel não permite esta operação.');
        req.identidade = identidade;
        next();
      };
    },
    final(app) {
      // Fail-closed: o que não foi declarado exige credencial antes de responder 404.
      app.use(this.exigir('cliente', 'admin', 'servico'), () => { throw new Problema(404, 'Nenhum registro corresponde ao identificador informado.'); });
      app.use((erro, req, res, next) => {
        let { status, message: detail, extensoes } = erro;
        if (!(erro instanceof Problema)) {
          extensoes = {};
          if (erro.type === 'entity.parse.failed') [status, detail] = [400, 'O corpo deve ser um JSON válido.'];
          else if (erro.type === 'entity.too.large') [status, detail] = [413, 'O corpo excede o limite permitido.'];
          else if (status >= 400 && status < 500) [status, detail] = [400, 'Requisição inválida.'];
          else {
            [status, detail] = [500, 'Não foi possível concluir a operação.'];
            registrar('erro', { servico, traceId: req.traceId, erro: sanitizar(erro), stack: String(erro.stack).split('\n').slice(1, 6).map(sanitizar) });
          }
        }
        res.status(status).type('application/problem+json')
          .send(JSON.stringify(montarProblema(status, detail, req.originalUrl.split('?')[0], req.traceId, extensoes)));
      });
    }
  };
}

module.exports = { Problema, criarSeguranca, validar, paginar, emitirToken, verificarToken, chavePublica, chavePrivada, exigirEnv, exigirTls, sanitizar, redigir, registrar, montarProblema, uuid };
