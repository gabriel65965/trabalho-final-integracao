const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { gerarHash, conferir } = require('./senha');
const { verificarCodigo, decifrar } = require('./totp');

const OCIOSA_MS = 30 * 60 * 1000;
const MAXIMA_MS = 8 * 60 * 60 * 1000;
const resumir = t => createHash('sha256').update(t).digest('hex');
const normalizar = email => email.trim().toLowerCase();

function criarContas(banco, chaveTotp, { producao = false, agora = Date.now } = {}) {
  const porEmail = email => banco.prepare('SELECT * FROM usuarios WHERE email = ?').get(normalizar(email));

  async function cadastrar({ nome, email, senha, papel = 'cliente', totp = null, situacao = 'pendente' }) {
    const hash = await gerarHash(senha);
    const id = randomUUID();
    const { changes } = banco.prepare(`INSERT INTO usuarios (id, nome, email, senha_hash, papel, totp, criado_em, situacao)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(email) DO NOTHING`)
      .run(id, nome.trim(), normalizar(email), hash, papel, totp, new Date(agora()).toISOString(), situacao);
    return changes ? id : null;
  }

  // resultado: ok | invalido | codigo | sem_segundo_fator | pendente | recusado
  async function autenticar({ email, senha, codigo }) {
    const u = porEmail(email);
    if (!await conferir(senha, u?.senha_hash)) return { resultado: 'invalido', id: u?.id };
    if (u.totp) {
      if (!codigo) return { resultado: 'codigo', id: u.id };
      const passo = verificarCodigo(decifrar(u.totp, chaveTotp), codigo, agora());
      // Consumo atômico: o mesmo código não serve duas vezes.
      if (passo === null || !banco.prepare('UPDATE usuarios SET totp_passo = ? WHERE id = ? AND totp_passo < ?').run(passo, u.id, passo).changes) {
        return { resultado: 'invalido', id: u.id };
      }
    } else if (u.papel === 'admin' && producao) return { resultado: 'sem_segundo_fator', id: u.id };
    // Só depois da senha e do segundo fator, para não revelar a estranhos quem tem conta.
    if (u.situacao !== 'aprovado') return { resultado: u.situacao, id: u.id };
    const token = randomBytes(32).toString('base64url');
    const t = agora();
    banco.prepare('DELETE FROM sessoes WHERE expira_ms <= ? OR vista_ms <= ?').run(t, t - OCIOSA_MS);
    // Só abre sessão se a senha e a aprovação ainda valerem: evita corrida com troca de senha e bloqueio.
    const { changes } = banco.prepare(`INSERT INTO sessoes (hash, usuario_id, vista_ms, expira_ms)
      SELECT ?, id, ?, ? FROM usuarios WHERE id = ? AND senha_hash = ? AND situacao = 'aprovado'`).run(resumir(token), t, t + MAXIMA_MS, u.id, u.senha_hash);
    return changes ? { resultado: 'ok', id: u.id, token } : { resultado: 'invalido', id: u.id };
  }

  function sessao(token, passiva) {
    if (!/^[\w-]{43}$/.test(token || '')) return null;
    const t = agora(); const hash = resumir(token);
    // Papel e conta vêm sempre do banco: mudança de papel vale na próxima requisição.
    const u = banco.prepare(`SELECT u.id, u.nome, u.email, u.papel FROM sessoes s JOIN usuarios u ON u.id = s.usuario_id
      WHERE s.hash = ? AND s.expira_ms > ? AND s.vista_ms > ? AND u.situacao = 'aprovado'`).get(hash, t, t - OCIOSA_MS);
    // A atualização automática da tela não conta como uso, senão a sessão nunca ficaria ociosa.
    if (u && !passiva) banco.prepare('UPDATE sessoes SET vista_ms = ? WHERE hash = ?').run(t, hash);
    return u || null;
  }

  const encerrar = token => banco.prepare('DELETE FROM sessoes WHERE hash = ?').run(resumir(token || ''));
  const encerrarTodas = id => banco.prepare('DELETE FROM sessoes WHERE usuario_id = ?').run(id);

  async function trocarSenha(id, atual, nova) {
    const u = banco.prepare('SELECT senha_hash FROM usuarios WHERE id = ?').get(id);
    if (!await conferir(atual, u?.senha_hash)) return false;
    const hash = await gerarHash(nova);
    banco.exec('BEGIN IMMEDIATE');
    try {
      const { changes } = banco.prepare('UPDATE usuarios SET senha_hash = ? WHERE id = ? AND senha_hash = ?').run(hash, id, u.senha_hash);
      if (changes) encerrarTodas(id);
      banco.exec('COMMIT');
      return changes === 1;
    } catch (erro) { banco.exec('ROLLBACK'); throw erro; }
  }

  // Remove nome, e-mail e sessões. Pedidos guardam só o UUID, que deixa de identificar alguém.
  async function excluir(id, senha) {
    const u = banco.prepare('SELECT senha_hash FROM usuarios WHERE id = ?').get(id);
    if (!await conferir(senha, u?.senha_hash)) return false;
    return banco.prepare("DELETE FROM usuarios WHERE id = ? AND papel = 'cliente' AND senha_hash = ?").run(id, u.senha_hash).changes === 1;
  }

  // Pendentes primeiro. Administrador não aparece nem pode ser alterado por aqui.
  const listarClientes = ({ limit, offset }) => banco.prepare(`SELECT id, nome, email, situacao, criado_em AS criadoEm FROM usuarios
    WHERE papel = 'cliente' ORDER BY situacao <> 'pendente', criado_em DESC, id LIMIT ? OFFSET ?`).all(limit, offset);

  // resultado: ok | inexistente | conflito. Decisão, sessões e auditoria valem juntas ou não valem.
  function decidir({ id, de, para, admin, traceId }) {
    banco.exec('BEGIN IMMEDIATE');
    try {
      const u = banco.prepare("SELECT situacao FROM usuarios WHERE id = ? AND papel = 'cliente'").get(id);
      // Quem decide vê a situação atual: tela antiga não desfaz a decisão de outro administrador.
      const resultado = !u ? 'inexistente' : u.situacao !== de ? 'conflito' : 'ok';
      if (resultado === 'ok') {
        banco.prepare('UPDATE usuarios SET situacao = ? WHERE id = ?').run(para, id);
        encerrarTodas(id);
      }
      auditar({ usuario: admin, acao: 'conta_situacao', alvo: id, detalhe: `${de}->${para}`, resultado, traceId });
      banco.exec('COMMIT');
      return resultado;
    } catch (erro) { banco.exec('ROLLBACK'); throw erro; }
  }

  function auditar({ usuario = null, acao, alvo = null, detalhe = null, resultado, traceId }) {
    banco.prepare('INSERT INTO auditoria (quando, usuario_id, acao, alvo, detalhe, resultado, trace_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(new Date(agora()).toISOString(), usuario, acao, alvo, detalhe, resultado, traceId);
  }
  const auditoria = ({ limit, offset }) => banco.prepare(`SELECT quando, usuario_id AS usuarioId, acao, alvo, detalhe, resultado, trace_id AS traceId
    FROM auditoria ORDER BY id DESC LIMIT ? OFFSET ?`).all(limit, offset);

  return { cadastrar, autenticar, sessao, encerrar, encerrarTodas, trocarSenha, excluir, listarClientes, decidir, auditar, auditoria, normalizar, resumir, MAXIMA_MS };
}

module.exports = { criarContas };
