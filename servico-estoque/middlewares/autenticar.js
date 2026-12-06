const supabase = require('../config/auth');

module.exports = async (req, res, next) => {
  const match = /^Bearer (\S+)$/i.exec(req.headers.authorization || '');
  if (!match) return res.status(401).json({ error: 'Token de acesso não informado.' });

  try {
    const { data, error } = await supabase.auth.getUser(match[1]);
    if (error?.status === 0 || error?.status >= 500) {
      return res.status(503).json({ error: 'Supabase indisponível.' });
    }
    if (error || !data?.user) return res.status(401).json({ error: 'Token de acesso inválido.' });
    req.usuario = data.user;
    return next();
  } catch {
    return res.status(503).json({ error: 'Não foi possível validar o token.' });
  }
};
