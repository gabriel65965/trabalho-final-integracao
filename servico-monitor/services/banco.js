const { DatabaseSync } = require('node:sqlite');
const { mkdirSync } = require('node:fs');
const path = require('node:path');

const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const positivo = n => Number.isSafeInteger(n) && n > 0;
const estados = {
  'pedido.criado': 'PENDENTE', 'pedido.pendente': 'PENDENTE',
  'pedido.confirmado': 'CONFIRMADO', 'pedido.recusado': 'RECUSADO'
};

function validar(origem, e) {
  let ok = Boolean(e) && typeof e === 'object' && uuid.test(e.eventoId) && positivo(e.produtoId);
  if (ok && origem === 'pedidos.eventos') {
    ok = uuid.test(e.pedidoId) && positivo(e.quantidade) && positivo(e.sequencia) &&
      Object.hasOwn(estados, e.tipo) && estados[e.tipo] === e.status &&
      (e.motivo === null || (typeof e.motivo === 'string' && e.motivo.length <= 300)) &&
      (e.donoId === undefined || e.donoId === null || uuid.test(e.donoId)) &&
      typeof e.timestamp === 'string' && Number.isFinite(Date.parse(e.timestamp));
  } else if (ok && origem === 'estoque.eventos') {
    ok = ['ENTRADA', 'SAIDA'].includes(e.tipo) && positivo(e.quantidadeMovimentada) &&
      Number.isSafeInteger(e.saldoAtual) && e.saldoAtual >= 0;
  } else ok = false;
  if (!ok) throw new Error('Contrato de evento inválido.');
}

const migracoes = [
  `CREATE TABLE IF NOT EXISTS pedidos (
     id TEXT PRIMARY KEY, sequencia INTEGER NOT NULL, produto_id INTEGER NOT NULL, quantidade INTEGER NOT NULL,
     status TEXT NOT NULL, motivo TEXT, atualizado_em TEXT NOT NULL, recebido_ms INTEGER NOT NULL
   );
   CREATE TABLE IF NOT EXISTS baixas (
     evento_id TEXT PRIMARY KEY, produto_id INTEGER NOT NULL, tipo TEXT NOT NULL,
     quantidade INTEGER NOT NULL, saldo_atual INTEGER NOT NULL, recebido_ms INTEGER NOT NULL
   );`,
  `ALTER TABLE pedidos ADD COLUMN dono_id TEXT;
   CREATE INDEX monitor_dono ON pedidos(dono_id, sequencia);`
];

function criarMonitor(arquivo, toleranciaMs = 30000, { migrar = process.env.NODE_ENV !== 'production' } = {}) {
  if (arquivo !== ':memory:') mkdirSync(path.dirname(path.resolve(arquivo)), { recursive: true });
  const banco = new DatabaseSync(arquivo);
  banco.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  let versao = banco.prepare('PRAGMA user_version').get().user_version;
  if (versao > migracoes.length || (versao < migracoes.length && !migrar)) {
    banco.close();
    throw new Error('Migration pendente ou banco mais novo: execute npm run migrar antes de iniciar.');
  }
  for (; versao < migracoes.length; versao++) {
    banco.exec(`BEGIN IMMEDIATE; ${migracoes[versao]} PRAGMA user_version = ${versao + 1}; COMMIT;`);
  }

  // As duas gravações são idempotentes: reentregas do RabbitMQ não mudam o resultado.
  function registrar(origem, e, agora = Date.now()) {
    if (origem === 'pedidos.eventos') {
      banco.prepare(`INSERT INTO pedidos (id, sequencia, produto_id, quantidade, status, motivo, atualizado_em, recebido_ms, dono_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET sequencia = excluded.sequencia, status = excluded.status,
          motivo = excluded.motivo, atualizado_em = excluded.atualizado_em, recebido_ms = excluded.recebido_ms
        WHERE excluded.sequencia > pedidos.sequencia`)
        .run(e.pedidoId.toLowerCase(), e.sequencia, e.produtoId, e.quantidade, e.status, e.motivo, e.timestamp, agora, e.donoId?.toLowerCase() ?? null);
      return e.pedidoId.toLowerCase();
    }
    banco.prepare('INSERT OR IGNORE INTO baixas VALUES (?, ?, ?, ?, ?, ?)')
      .run(e.eventoId.toLowerCase(), e.produtoId, e.tipo, e.quantidadeMovimentada, e.saldoAtual, agora);
    return e.eventoId.toLowerCase();
  }

  // O ID do pedido é o ID do evento de baixa. Essa igualdade liga os dois serviços.
  function avaliar(p, agora) {
    const temBaixa = p.baixa_tipo !== null;
    const confere = p.baixa_tipo === 'SAIDA' && p.baixa_produto === p.produto_id && p.baixa_quantidade === p.quantidade;
    if (temBaixa && !confere) return ['DIVERGENTE', 'A baixa recebida do Estoque não corresponde ao pedido.'];
    const prazoVencido = desde => agora - desde > toleranciaMs;
    if (p.status === 'CONFIRMADO') {
      if (temBaixa) return ['OK', 'Pedido confirmado e baixa recebida do Estoque.'];
      return prazoVencido(p.recebido_ms) ?
        ['DIVERGENTE', 'Pedido confirmado, mas o evento de baixa não chegou no prazo.'] :
        ['AGUARDANDO', 'Aguardando o evento de baixa.'];
    }
    if (p.status === 'RECUSADO') {
      return temBaixa ? ['DIVERGENTE', 'Pedido recusado, mas houve baixa no Estoque.'] : ['RECUSADO', p.motivo];
    }
    if (temBaixa) {
      return prazoVencido(Math.max(p.recebido_ms, p.baixa_ms)) ?
        ['DIVERGENTE', 'Estoque baixado sem confirmação do pedido. Repita com a mesma Idempotency-Key.'] :
        ['AGUARDANDO', 'Baixa recebida; aguardando a confirmação do pedido.'];
    }
    return ['PENDENTE', p.motivo || 'Pedido em processamento.'];
  }

  const consulta = `SELECT p.*, b.tipo AS baixa_tipo, b.produto_id AS baixa_produto,
      b.quantidade AS baixa_quantidade, b.recebido_ms AS baixa_ms
    FROM pedidos p LEFT JOIN baixas b ON b.evento_id = p.id`;

  function apresentar(p, agora) {
    const [situacao, detalhe] = avaliar(p, agora);
    return {
      pedido_id: p.id, situacao, detalhe, status_pedido: p.status, produto_id: p.produto_id,
      quantidade: p.quantidade, baixa_recebida: p.baixa_tipo !== null, atualizado_em: p.atualizado_em
    };
  }

  // A posse está na consulta. Admin é a exceção explícita.
  function listar(quem, { limit, offset }, agora = Date.now()) {
    const linhas = quem.papel === 'admin' ?
      banco.prepare(`${consulta} ORDER BY p.sequencia DESC LIMIT ? OFFSET ?`).all(limit, offset) :
      banco.prepare(`${consulta} WHERE p.dono_id = ? ORDER BY p.sequencia DESC LIMIT ? OFFSET ?`).all(quem.id, limit, offset);
    return linhas.map(p => apresentar(p, agora));
  }

  function buscar(id, quem, agora = Date.now()) {
    const p = quem.papel === 'admin' ? banco.prepare(`${consulta} WHERE p.id = ?`).get(id.toLowerCase()) :
      banco.prepare(`${consulta} WHERE p.id = ? AND p.dono_id = ?`).get(id.toLowerCase(), quem.id);
    return p && apresentar(p, agora);
  }

  function resumo(quem, agora = Date.now()) {
    const contagem = { OK: 0, RECUSADO: 0, PENDENTE: 0, AGUARDANDO: 0, DIVERGENTE: 0 };
    const linhas = quem.papel === 'admin' ? banco.prepare(consulta).iterate() :
      banco.prepare(`${consulta} WHERE p.dono_id = ?`).iterate(quem.id);
    for (const p of linhas) contagem[avaliar(p, agora)[0]]++;
    return contagem;
  }

  return { registrar, listar, buscar, resumo, fechar: () => banco.close() };
}

module.exports = { criarMonitor, validar };
