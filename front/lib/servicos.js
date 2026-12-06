const { emitirToken, Problema } = require('../config/seguranca');

// Cliente único dos microsserviços: credencial curta por chamada, timeout e tradução de erro.
function criarServicos(destinos, chave, timeoutMs = 35000) {
  return async function chamar(servico, caminho, { usuario, traceId, corpo, chaveIdempotencia, prazo = timeoutMs }) {
    let r; let dados;
    try {
      r = await fetch(destinos[servico] + caminho, {
        method: corpo ? 'POST' : 'GET', body: corpo && JSON.stringify(corpo), redirect: 'error', signal: AbortSignal.timeout(prazo),
        headers: {
          Accept: 'application/json', 'X-Request-Id': traceId,
          Authorization: `Bearer ${emitirToken(chave, { iss: 'gateway', aud: servico, sub: usuario.id, papel: usuario.papel })}`,
          ...(corpo && { 'Content-Type': 'application/json' }), ...(chaveIdempotencia && { 'Idempotency-Key': chaveIdempotencia })
        }
      });
      dados = await r.json();
    } catch {
      throw new Problema(503, 'O serviço está indisponível. Tente novamente.');
    }
    if (r.ok) return { status: r.status, dados };
    if ([400, 404, 409].includes(r.status) && typeof dados?.detail === 'string') {
      const ext = {};
      if (Array.isArray(dados.invalidParams)) ext.invalidParams = dados.invalidParams;
      if (dados.pedido) ext.pedido = dados.pedido;
      throw new Problema(r.status, dados.detail, ext);
    }
    throw new Problema(503, 'O serviço está indisponível. Tente novamente.', dados?.pedido ? { pedido: dados.pedido } : {});
  };
}

module.exports = { criarServicos };
