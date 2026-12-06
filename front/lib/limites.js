// Contadores em memória: valem para uma instância do gateway (ver CLAUDE.md).
function criarLimite(maximo, janelaMs, agora = Date.now) {
  const mapa = new Map();
  return function consumir(chave) {
    const t = agora();
    if (mapa.size > 10000) for (const [k, v] of mapa) if (v.ate <= t) mapa.delete(k);
    let item = mapa.get(chave);
    if (!item || item.ate <= t) { item = { usos: 0, ate: t + janelaMs }; mapa.set(chave, item); }
    item.usos++;
    return item.usos > maximo ? Math.max(1, Math.ceil((item.ate - t) / 1000)) : 0;
  };
}

// Por conta: atrasa progressivamente, sem nunca trancar. Trancar deixaria um estranho bloquear a vítima.
function criarAtraso({ livres = 3, baseMs = 250, tetoMs = 4000, janelaMs = 900000, agora = Date.now } = {}) {
  const mapa = new Map();
  return {
    espera(chave) {
      const item = mapa.get(chave);
      if (!item || item.ate <= agora() || item.falhas <= livres) return 0;
      return Math.min(tetoMs, baseMs * 2 ** (item.falhas - livres - 1));
    },
    // Conta antes de verificar, para tentativas simultâneas também somarem.
    contar(chave) {
      if (mapa.size > 10000) for (const [k, v] of mapa) if (v.ate <= agora()) mapa.delete(k);
      const item = mapa.get(chave);
      mapa.set(chave, { falhas: (item && item.ate > agora() ? Math.min(item.falhas, 40) : 0) + 1, ate: agora() + janelaMs });
    },
    zerar(chave) { mapa.delete(chave); }
  };
}

module.exports = { criarLimite, criarAtraso };
